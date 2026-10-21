import {
  BANNED_NAME_PATTERN_MAX,
  type BannedNameAction,
  type BannedNameMatchType,
  createBannedNameRegex,
  foldBannedNameText,
} from '@squad/shared-config/banned-names';
import {
  REGEX_MATCH_TIMEOUT_MS,
  REGEX_TOTAL_BUDGET_MS,
  RegexMatchTimeoutError,
  type RegexRunner,
  testRegexWithinBudget,
  threadCpuMs,
} from '@squad/shared-config/bounded-regex';

export { REGEX_MATCH_TIMEOUT_MS, REGEX_TOTAL_BUDGET_MS };

/** One row read from `banned_name_rules`, as needed to compile a matcher. */
export interface BannedNameRuleRow {
  id: string;
  pattern: string;
  matchType: BannedNameMatchType;
  reason: string | null;
  action: BannedNameAction;
}

/** Per-run budget and test seams handed to a regex rule's `test`. */
interface RegexRuleBudget {
  timeoutMs?: number;
  now?: (() => number) | undefined;
  runRegex?: RegexRunner | undefined;
}

interface CompiledBannedNameRule {
  id: string;
  matchType: BannedNameMatchType;
  reason: string | null;
  action: BannedNameAction;
  /**
   * Throws `RegexMatchTimeoutError` when a regex rule exceeds its time budget.
   * `budget.timeoutMs` caps a regex rule's run (default {@link REGEX_MATCH_TIMEOUT_MS}) and
   * `budget.now` / `budget.runRegex` replace its clock and runner; exact and substring rules
   * ignore the budget.
   */
  test: (nickname: string, budget?: RegexRuleBudget) => boolean;
}

/**
 * Rules compiled and bucketed by match tier. Evaluation order is
 * exact -> substring -> regex, first match wins (BANNAME-2 acceptance
 * criteria); within a tier, rules are tested in the order they were
 * compiled, which the cache loads in `created_at` (then `id`) order.
 */
export interface CompiledBannedNameRuleSet {
  exact: CompiledBannedNameRule[];
  substring: CompiledBannedNameRule[];
  regex: CompiledBannedNameRule[];
}

export interface BannedNameMatch {
  ruleId: string;
  matchType: BannedNameMatchType;
  reason: string | null;
  action: BannedNameAction;
}

function compileBannedNameRule(row: BannedNameRuleRow): CompiledBannedNameRule | null {
  const pattern = row.pattern.trim();
  if (pattern.length === 0 || pattern.length > BANNED_NAME_PATTERN_MAX) return null;

  if (row.matchType === 'exact') {
    const folded = foldBannedNameText(pattern);
    return {
      id: row.id,
      matchType: row.matchType,
      reason: row.reason,
      action: row.action,
      test: (nickname) => foldBannedNameText(nickname) === folded,
    };
  }

  if (row.matchType === 'substring') {
    const folded = foldBannedNameText(pattern);
    if (folded.length === 0) return null;
    return {
      id: row.id,
      matchType: row.matchType,
      reason: row.reason,
      action: row.action,
      test: (nickname) => foldBannedNameText(nickname).includes(folded),
    };
  }

  // Unsafe rules (stored before the API refused them, audit #115) and invalid
  // ones are dropped silently: one bad rule must never stall or break
  // ingestion for every other rule/player.
  const regex = createBannedNameRegex(pattern);
  if (!regex) return null;
  return {
    id: row.id,
    matchType: row.matchType,
    reason: row.reason,
    action: row.action,
    test: (nickname, { timeoutMs = REGEX_MATCH_TIMEOUT_MS, now, runRegex } = {}) =>
      testRegexWithinBudget(regex, nickname, timeoutMs, { now, runRegex }),
  };
}

/** Compiles active rule rows into the tiered set `matchBannedNickname` evaluates. */
export function compileBannedNameRules(rows: BannedNameRuleRow[]): CompiledBannedNameRuleSet {
  const compiled: CompiledBannedNameRuleSet = { exact: [], substring: [], regex: [] };
  for (const row of rows) {
    const rule = compileBannedNameRule(row);
    if (!rule) continue;
    compiled[rule.matchType].push(rule);
  }
  return compiled;
}

/** Optional hooks for {@link matchBannedNickname}. */
export interface MatchBannedNicknameOptions {
  /** Called with the rule id when a regex rule exceeds `REGEX_MATCH_TIMEOUT_MS`. */
  onRegexTimeout?: (ruleId: string) => void;
  /**
   * Clock in milliseconds that the regex budgets are measured with (default: CPU time of the
   * calling thread, so a paused or descheduled process does not spend them). Tests inject a fake
   * clock to make budget exhaustion deterministic.
   */
  now?: () => number;
  /**
   * Runs one regex rule under its budget (default: the `vm` sandbox). Tests inject a runner that
   * throws `RegexMatchTimeoutError` to exercise the timeout path without racing a wall-clock
   * deadline.
   */
  runRegex?: RegexRunner;
}

/**
 * Runs a nickname through the compiled rule set: exact rules first, then
 * substring, then regex; returns the first match or null. Matching is
 * case-insensitive for every match type; exact and substring rules compare
 * `foldBannedNameText` keys (NFKC, invisible characters stripped), the same
 * rule the API check and the web preview apply.
 *
 * A regex rule that uses up `REGEX_MATCH_TIMEOUT_MS` of CPU time is treated as
 * not matching (and reported through `onRegexTimeout`), so one pathological
 * rule costs at most that budget per nickname and never hides the rules after
 * it. All regex rules together get `REGEX_TOTAL_BUDGET_MS`: once it is spent,
 * the rules not yet tried are skipped and reported the same way. A timeout
 * after the thread barely ran (the process was paused or descheduled) is
 * retried once instead of letting a banned name through, see
 * `testRegexWithinBudget`.
 */
export function matchBannedNickname(
  nickname: string,
  compiled: CompiledBannedNameRuleSet,
  options: MatchBannedNicknameOptions = {},
): BannedNameMatch | null {
  const toMatch = (rule: CompiledBannedNameRule): BannedNameMatch => ({
    ruleId: rule.id,
    matchType: rule.matchType,
    reason: rule.reason,
    action: rule.action,
  });

  for (const rule of [...compiled.exact, ...compiled.substring]) {
    if (rule.test(nickname)) return toMatch(rule);
  }

  const now = options.now ?? threadCpuMs;
  const regexDeadline = now() + REGEX_TOTAL_BUDGET_MS;
  for (const rule of compiled.regex) {
    const remainingMs = regexDeadline - now();
    if (remainingMs <= 0) {
      options.onRegexTimeout?.(rule.id);
      continue;
    }
    try {
      const timeoutMs = Math.min(REGEX_MATCH_TIMEOUT_MS, Math.ceil(remainingMs));
      if (rule.test(nickname, { timeoutMs, now, runRegex: options.runRegex })) {
        return toMatch(rule);
      }
    } catch (err) {
      if (!(err instanceof RegexMatchTimeoutError)) throw err;
      options.onRegexTimeout?.(rule.id);
    }
  }
  return null;
}
