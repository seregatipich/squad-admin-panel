import {
  type BannedNameRuleForMatch,
  createBannedNameRegex,
  findBannedNameRuleMatch,
} from '@squad/shared-config';
import {
  REGEX_MATCH_TIMEOUT_MS,
  REGEX_TOTAL_BUDGET_MS,
  RegexMatchTimeoutError,
  type RegexRunner,
  testRegexWithinBudget,
  threadCpuMs,
} from '@squad/shared-config/bounded-regex';

export {
  REGEX_MATCH_TIMEOUT_MS,
  REGEX_TOTAL_BUDGET_MS,
  RegexMatchTimeoutError,
  type RegexRunner,
} from '@squad/shared-config/bounded-regex';

/** Optional hooks and budgets for {@link findBannedNameRuleMatchBounded}. */
export interface BoundedBannedNameMatchOptions {
  /** Called with the rule id when a regex rule timed out or was skipped for lack of budget. */
  onRegexTimeout?: (ruleId: string) => void;
  /** Per-rule budget in milliseconds (default {@link REGEX_MATCH_TIMEOUT_MS}). */
  regexTimeoutMs?: number;
  /** Budget for all regex rules together (default {@link REGEX_TOTAL_BUDGET_MS}). */
  regexTotalBudgetMs?: number;
  /**
   * Clock in milliseconds that the budgets are measured with (default: CPU
   * time of the calling thread, so a paused or descheduled process does not
   * spend them). Tests inject a fake clock to make budget exhaustion
   * deterministic.
   */
  now?: () => number;
  /**
   * Runs one regex rule under its budget (default: the `vm` sandbox). Tests
   * inject a runner that throws `RegexMatchTimeoutError` to exercise the
   * timeout path without racing a wall-clock deadline.
   */
  runRegex?: RegexRunner;
}

/**
 * {@link findBannedNameRuleMatch} with the regex tier run under a time limit:
 * same evaluation order (exact, substring, then regex, first match wins, unsafe
 * or invalid regex rules never match), but every regex rule gets a per-rule and
 * a total CPU-time budget (see {@link REGEX_MATCH_TIMEOUT_MS}). A rule that
 * exceeds it counts as not matching and is reported through `onRegexTimeout`,
 * so one pathological rule never hides the rules after it. A timeout after the
 * thread barely ran (the process was paused or descheduled) is retried once
 * instead of failing open, see `testRegexWithinBudget`.
 *
 * @param rules - Active rules, pre-sorted by `created_at` then `id`.
 * @param nickname - The nickname to check.
 * @param options - Budgets, the timeout hook and the clock/runner seams.
 * @returns The first matching rule, or `null`.
 * @throws Any error from the regex runner other than `RegexMatchTimeoutError`.
 */
export function findBannedNameRuleMatchBounded<T extends BannedNameRuleForMatch>(
  rules: readonly T[],
  nickname: string,
  options: BoundedBannedNameMatchOptions = {},
): T | null {
  const plainMatch = findBannedNameRuleMatch(
    rules.filter((rule) => rule.match_type !== 'regex'),
    nickname,
  );
  if (plainMatch) return plainMatch;

  const perRuleMs = options.regexTimeoutMs ?? REGEX_MATCH_TIMEOUT_MS;
  const now = options.now ?? threadCpuMs;
  const deadline = now() + (options.regexTotalBudgetMs ?? REGEX_TOTAL_BUDGET_MS);
  for (const rule of rules) {
    if (rule.match_type !== 'regex' || rule.pattern.length === 0) continue;
    const regex = createBannedNameRegex(rule.pattern);
    if (!regex) continue;
    const remainingMs = deadline - now();
    if (remainingMs <= 0) {
      options.onRegexTimeout?.(rule.id);
      continue;
    }
    try {
      const budgetMs = Math.min(perRuleMs, Math.ceil(remainingMs));
      if (testRegexWithinBudget(regex, nickname, budgetMs, { now, runRegex: options.runRegex })) {
        return rule;
      }
    } catch (err) {
      if (!(err instanceof RegexMatchTimeoutError)) throw err;
      options.onRegexTimeout?.(rule.id);
    }
  }
  return null;
}
