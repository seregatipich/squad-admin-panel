import { createContext, Script } from 'node:vm';
import {
  type BannedNameRuleForMatch,
  createBannedNameRegex,
  findBannedNameRuleMatch,
} from '@squad/shared-config';

/**
 * Wall-clock budget for one regex rule against one nickname. Same value as the
 * log-ingest matcher (`apps/workers/src/log-ingest/banname/matcher.ts`): stored
 * patterns are operator-supplied and the nickname is caller-supplied, so a
 * pattern the safety check still accepts can spend ~100 ms backtracking, and the
 * check route would stall the event loop once per such rule.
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

/** Thrown by {@link testRegexWithTimeout} when the regex ran past its budget. */
class RegexMatchTimeoutError extends Error {}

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
}

/**
 * {@link findBannedNameRuleMatch} with the regex tier run under a time limit:
 * the same evaluation order (exact, substring, then regex, first match wins,
 * unsafe or invalid regex rules never match), but every regex rule is evaluated
 * with a per-rule and a total wall-clock budget, like the log-ingest matcher.
 * A rule that exceeds its budget counts as not matching and is reported through
 * `onRegexTimeout`, so one pathological rule never hides the rules after it.
 *
 * @param rules - Active rules, pre-sorted by `created_at` then `id`.
 * @param nickname - The nickname to check.
 * @param options - Budgets and the timeout hook.
 * @returns The first matching rule, or `null`.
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
  const deadline = performance.now() + (options.regexTotalBudgetMs ?? REGEX_TOTAL_BUDGET_MS);
  for (const rule of rules) {
    if (rule.match_type !== 'regex' || rule.pattern.length === 0) continue;
    const regex = createBannedNameRegex(rule.pattern);
    if (!regex) continue;
    const remainingMs = deadline - performance.now();
    if (remainingMs <= 0) {
      options.onRegexTimeout?.(rule.id);
      continue;
    }
    try {
      if (testRegexWithTimeout(regex, nickname, Math.min(perRuleMs, Math.ceil(remainingMs)))) {
        return rule;
      }
    } catch (err) {
      if (!(err instanceof RegexMatchTimeoutError)) throw err;
      options.onRegexTimeout?.(rule.id);
    }
  }
  return null;
}
