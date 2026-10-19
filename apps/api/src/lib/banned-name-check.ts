import { createContext, Script } from 'node:vm';
import {
  type BannedNameRuleForMatch,
  createBannedNameRegex,
  findBannedNameRuleMatch,
} from '@squad/shared-config';

/**
 * Wall-clock budget for one regex rule against one nickname. Same value as the
 * log-ingest matcher (`apps/workers/src/log-ingest/banname/matcher.ts`): stored
 * patterns are operator-supplied, so a pattern the safety check accepts can
 * still spend ~100 ms backtracking and stall the event loop once per such rule.
 *
 * The budget is wall-clock time, not CPU time: a process descheduled for longer
 * than this can see a trivial rule reported as a timeout and treated as not
 * matching (fail open). At 50 ms no trivial rule timed out in 3000 calls at a
 * load average of about 30 on 8 cores; budgets of 10 ms and below did
 * (issue #207).
 */
export const REGEX_MATCH_TIMEOUT_MS = 50;

/**
 * Wall-clock budget for every regex rule together against one nickname; once
 * it is spent the regex rules not yet tried are skipped and reported like a
 * timeout.
 */
export const REGEX_TOTAL_BUDGET_MS = 150;

/**
 * One shared sandbox for bounded regex evaluation. `vm`'s `timeout` interrupts
 * V8's backtracking engine, which a plain `RegExp.test` call cannot be.
 * Evaluation is synchronous, so reusing one context is safe.
 */
const regexSandbox = createContext({ regex: /$^/, nickname: '' });
const regexTestScript = new Script('regex.test(nickname)');

/**
 * Thrown by a {@link RegexRunner} when the regex ran past its budget;
 * {@link findBannedNameRuleMatchBounded} treats the rule as not matching.
 */
export class RegexMatchTimeoutError extends Error {}

/**
 * Runs `regex` against `nickname` within `timeoutMs` milliseconds.
 *
 * @returns Whether the regex matched.
 * @throws {RegexMatchTimeoutError} When the budget ran out first.
 */
export type RegexRunner = (regex: RegExp, nickname: string, timeoutMs: number) => boolean;

/** The production {@link RegexRunner}: the shared `vm` sandbox with a wall-clock timeout. */
function testRegexWithTimeout(regex: RegExp, nickname: string, timeoutMs: number): boolean {
  regexSandbox.regex = regex;
  regexSandbox.nickname = nickname;
  try {
    return regexTestScript.runInContext(regexSandbox, { timeout: timeoutMs }) === true;
  } catch (err) {
    if ((err as { code?: string }).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') {
      throw new RegexMatchTimeoutError();
    }
    throw err;
  }
}

/** Optional hooks and budgets for {@link findBannedNameRuleMatchBounded}. */
export interface BoundedBannedNameMatchOptions {
  /** Called with the rule id when a regex rule timed out or was skipped for lack of budget. */
  onRegexTimeout?: (ruleId: string) => void;
  /** Per-rule budget in milliseconds (default {@link REGEX_MATCH_TIMEOUT_MS}). */
  regexTimeoutMs?: number;
  /** Budget for all regex rules together (default {@link REGEX_TOTAL_BUDGET_MS}). */
  regexTotalBudgetMs?: number;
  /**
   * Monotonic clock in milliseconds that the total budget is measured with
   * (default `performance.now`). Tests inject a fake clock to make budget
   * exhaustion deterministic.
   */
  now?: () => number;
  /**
   * Runs one regex rule under its budget (default: the `vm` sandbox). Tests
   * inject a runner that throws {@link RegexMatchTimeoutError} to exercise the
   * timeout path without racing a wall-clock deadline.
   */
  runRegex?: RegexRunner;
}

/**
 * {@link findBannedNameRuleMatch} with the regex tier run under a time limit:
 * same evaluation order (exact, substring, then regex, first match wins, unsafe
 * or invalid regex rules never match), but every regex rule gets a per-rule and
 * a total wall-clock budget. A rule that exceeds it counts as not matching and
 * is reported through `onRegexTimeout`, so one pathological rule never hides the
 * rules after it.
 *
 * @param rules - Active rules, pre-sorted by `created_at` then `id`.
 * @param nickname - The nickname to check.
 * @param options - Budgets, the timeout hook and the clock/runner seams.
 * @returns The first matching rule, or `null`.
 * @throws Any error from the regex runner other than {@link RegexMatchTimeoutError}.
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
  const now = options.now ?? (() => performance.now());
  const runRegex = options.runRegex ?? testRegexWithTimeout;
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
      if (runRegex(regex, nickname, Math.min(perRuleMs, Math.ceil(remainingMs)))) {
        return rule;
      }
    } catch (err) {
      if (!(err instanceof RegexMatchTimeoutError)) throw err;
      options.onRegexTimeout?.(rule.id);
    }
  }
  return null;
}
