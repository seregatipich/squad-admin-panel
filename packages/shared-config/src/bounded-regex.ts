import { createContext, Script } from 'node:vm';

/**
 * Budget for one regex rule against one nickname, in milliseconds of CPU time
 * on the calling thread. Rules are operator-supplied and nicknames
 * player-supplied, so a pattern the safety check accepts can still backtrack
 * for seconds and stall the event loop. Used by the API preview and by the
 * log-ingest worker, which enforces the rules on connect.
 *
 * At 50 ms no trivial rule timed out in 3000 calls at a load average of about
 * 30 on 8 cores; budgets of 10 ms and below did (issue #207).
 */
export const REGEX_MATCH_TIMEOUT_MS = 50;

/**
 * Budget for every regex rule together against one nickname, in milliseconds
 * of CPU time on the calling thread. Once it is spent the regex rules not yet
 * tried are skipped and reported like a timeout.
 */
export const REGEX_TOTAL_BUDGET_MS = 150;

/**
 * Share of a rule's budget the thread must have actually run for a timeout to
 * count as the regex being slow. A timeout after less CPU time than this means
 * the process was descheduled or paused (the `vm` deadline is wall-clock).
 */
const MIN_CPU_SHARE_OF_TIMED_OUT_RUN = 0.5;

/**
 * One shared sandbox for bounded regex evaluation. `vm`'s `timeout` interrupts
 * V8's backtracking engine, which a plain `RegExp.test` call cannot be.
 * Evaluation is synchronous, so reusing one context is safe.
 */
const regexSandbox = createContext({ regex: /$^/, nickname: '' });
const regexTestScript = new Script('regex.test(nickname)');

/**
 * Thrown by a {@link RegexRunner} when the regex ran past its budget; the
 * matchers treat the rule as not matching.
 */
export class RegexMatchTimeoutError extends Error {}

/**
 * Runs `regex` against `nickname` within `timeoutMs` milliseconds of wall-clock
 * time.
 *
 * @returns Whether the regex matched.
 * @throws {RegexMatchTimeoutError} When the budget ran out first.
 */
export type RegexRunner = (regex: RegExp, nickname: string, timeoutMs: number) => boolean;

/** The production {@link RegexRunner}: the shared `vm` sandbox with a wall-clock timeout. */
export const runRegexInSandbox: RegexRunner = (regex, nickname, timeoutMs) => {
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
};

/**
 * The production clock for the regex budgets: CPU time the calling thread has
 * used, in milliseconds. Unlike wall-clock time it does not advance while the
 * process is descheduled or paused, so a pause cannot spend a rule's budget.
 */
export function threadCpuMs(): number {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
}

/** Hooks for {@link testRegexWithinBudget}. */
export interface RegexBudgetHooks {
  /** Clock in milliseconds the run is measured with (default {@link threadCpuMs}). */
  now?: (() => number) | undefined;
  /** Runs one attempt (default {@link runRegexInSandbox}). */
  runRegex?: RegexRunner | undefined;
}

/**
 * Runs `regex` against `nickname` within `timeoutMs` and tells a slow regex
 * from a starved process. The `vm` deadline is wall-clock, so a process
 * descheduled for longer than the budget would see even a trivial rule time
 * out and the rule would count as not matching (fail open, which in log-ingest
 * lets a banned name join). When a timeout comes after the thread ran for less
 * than half of `timeoutMs`, the attempt is repeated once with the CPU time it
 * did not use; a regex that really is slow burns its whole budget and is never
 * repeated, so the total CPU time spent stays within `timeoutMs`.
 *
 * @param regex - The compiled rule.
 * @param nickname - The nickname to test.
 * @param timeoutMs - Budget for this rule in milliseconds.
 * @param hooks - Clock and runner seams for tests.
 * @returns Whether the regex matched.
 * @throws {RegexMatchTimeoutError} When the regex used up its budget.
 */
export function testRegexWithinBudget(
  regex: RegExp,
  nickname: string,
  timeoutMs: number,
  hooks: RegexBudgetHooks = {},
): boolean {
  const now = hooks.now ?? threadCpuMs;
  const runRegex = hooks.runRegex ?? runRegexInSandbox;
  const startedAt = now();
  try {
    return runRegex(regex, nickname, timeoutMs);
  } catch (err) {
    if (!(err instanceof RegexMatchTimeoutError)) throw err;
    const usedMs = now() - startedAt;
    if (usedMs >= timeoutMs * MIN_CPU_SHARE_OF_TIMED_OUT_RUN) throw err;
    return runRegex(regex, nickname, Math.max(1, Math.ceil(timeoutMs - usedMs)));
  }
}
