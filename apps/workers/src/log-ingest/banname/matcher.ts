import {
  type BannedNameAction,
  type BannedNameMatchType,
  type BannedNameRuleForMatch,
  compileBannedNameRegex,
  normalizeBannedNamePattern,
} from '@squad/shared-config/banned-names';
import {
  findBannedNameRuleMatchBounded,
  REGEX_MATCH_TIMEOUT_MS,
  REGEX_TOTAL_BUDGET_MS,
  type RegexRunner,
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

/**
 * Active rules in `created_at` (then `id`) order, in the shape the shared matcher takes. Rules
 * whose pattern is empty or over the limit are dropped when compiling.
 */
export type CompiledBannedNameRuleSet = BannedNameRuleForMatch[];

export interface BannedNameMatch {
  ruleId: string;
  matchType: BannedNameMatchType;
  reason: string | null;
  action: BannedNameAction;
}

/**
 * Prepares active rule rows for {@link matchBannedNickname}. Rows keep their order; a rule whose
 * pattern {@link normalizeBannedNamePattern} refuses is dropped, and unsafe or invalid regexes
 * (stored before the API refused them, audit #115) never match: one bad rule must never stall or
 * break ingestion for every other rule/player.
 */
export function compileBannedNameRules(rows: BannedNameRuleRow[]): CompiledBannedNameRuleSet {
  return rows.flatMap((row) => {
    const pattern = normalizeBannedNamePattern(row.pattern);
    if (pattern === null) return [];
    if (row.matchType === 'regex' && !compileBannedNameRegex(pattern)) return [];
    return [
      {
        id: row.id,
        pattern,
        match_type: row.matchType,
        reason: row.reason,
        action: row.action,
      },
    ];
  });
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
 * Runs a nickname through the compiled rules with the shared matcher
 * (`findBannedNameRuleMatchBounded`, the one the API check uses): exact rules first, then
 * substring, then regex; returns the first match or null. Matching is case-insensitive for every
 * match type; exact and substring rules compare `foldBannedNameText` keys (NFKC, invisible
 * characters stripped).
 *
 * A regex rule that uses up `REGEX_MATCH_TIMEOUT_MS` of CPU time is treated as not matching (and
 * reported through `onRegexTimeout`), so one pathological rule costs at most that budget per
 * nickname and never hides the rules after it. All regex rules together get
 * `REGEX_TOTAL_BUDGET_MS`: once it is spent, the rules not yet tried are skipped and reported the
 * same way.
 */
export function matchBannedNickname(
  nickname: string,
  compiled: CompiledBannedNameRuleSet,
  options: MatchBannedNicknameOptions = {},
): BannedNameMatch | null {
  const rule = findBannedNameRuleMatchBounded(compiled, nickname, options);
  if (!rule) return null;
  return {
    ruleId: rule.id,
    matchType: rule.match_type,
    reason: rule.reason,
    action: rule.action,
  };
}
