import { describe, expect, it } from 'vitest';
import {
  findBannedNameRuleMatchBounded,
  REGEX_MATCH_TIMEOUT_MS,
  REGEX_TOTAL_BUDGET_MS,
  RegexMatchTimeoutError,
  type RegexRunner,
  runRegexInSandbox,
  testRegexWithinBudget,
  threadCpuMs,
} from './bounded-regex.js';

// `a*a*a*b` passes the unsafe-pattern screen yet backtracks polynomially: the
// cost of one run on this nickname is seconds on any host, far above the
// production budget, so only the vm timeout ends it.
const PATHOLOGICAL_REGEX = /a*a*a*b/i;
const PATHOLOGICAL_NICKNAME = `${'a'.repeat(250)}!`;

/** A runner that times out `timeouts` times, then answers `matched`. */
function runnerTimingOut(timeouts: number, matched: boolean, calls: number[] = []): RegexRunner {
  return (_regex, _nickname, timeoutMs) => {
    calls.push(timeoutMs);
    if (calls.length <= timeouts) throw new RegexMatchTimeoutError();
    return matched;
  };
}

describe('production budgets', () => {
  it('keeps the per-rule and total budgets', () => {
    expect(REGEX_MATCH_TIMEOUT_MS).toBe(50);
    expect(REGEX_TOTAL_BUDGET_MS).toBe(150);
  });
});

describe('threadCpuMs', () => {
  it('reports the CPU time the thread has used and never goes backwards', () => {
    const before = threadCpuMs();
    for (let spin = 0; spin < 1e6; spin += 1) Math.sqrt(spin);
    expect(threadCpuMs()).toBeGreaterThan(before);
  });
});

describe('runRegexInSandbox', () => {
  it('returns whether the regex matched', () => {
    expect(runRegexInSandbox(/^bad/i, 'BadName', 50)).toBe(true);
    expect(runRegexInSandbox(/^bad/i, 'Good', 50)).toBe(false);
  });

  it('interrupts a pathological regex and reports a timeout on the production budget', () => {
    const started = performance.now();
    expect(() =>
      runRegexInSandbox(PATHOLOGICAL_REGEX, PATHOLOGICAL_NICKNAME, REGEX_MATCH_TIMEOUT_MS),
    ).toThrow(RegexMatchTimeoutError);
    // Unbounded this run takes seconds; the bound only proves it was cut short.
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it('rethrows an error that is not a timeout', () => {
    const throwing = { test: () => Reflect.ownKeys(null as never) } as unknown as RegExp;
    expect(() => runRegexInSandbox(throwing, 'x', 50)).toThrow(TypeError);
  });
});

describe('testRegexWithinBudget', () => {
  it('returns the runner result without a retry when it finishes in time', () => {
    const calls: number[] = [];
    const runRegex: RegexRunner = (_regex, _nickname, timeoutMs) => {
      calls.push(timeoutMs);
      return true;
    };

    expect(testRegexWithinBudget(/x/, 'x', 50, { now: () => 0, runRegex })).toBe(true);
    expect(calls).toEqual([50]);
  });

  it('propagates a timeout when the thread burned the budget, without a retry', () => {
    let clock = 0;
    const calls: number[] = [];
    const runRegex: RegexRunner = (_regex, _nickname, timeoutMs) => {
      calls.push(timeoutMs);
      clock += timeoutMs;
      throw new RegexMatchTimeoutError();
    };

    expect(() => testRegexWithinBudget(/x/, 'x', 50, { now: () => clock, runRegex })).toThrow(
      RegexMatchTimeoutError,
    );
    expect(calls).toEqual([50]);
  });

  it('retries once with the CPU time left when the thread barely ran (paused process)', () => {
    let clock = 0;
    const calls: number[] = [];
    const runRegex: RegexRunner = (_regex, _nickname, timeoutMs) => {
      calls.push(timeoutMs);
      if (calls.length === 1) {
        clock += 10.2;
        throw new RegexMatchTimeoutError();
      }
      return true;
    };

    expect(testRegexWithinBudget(/x/, 'x', 50, { now: () => clock, runRegex })).toBe(true);
    expect(calls).toEqual([50, 40]);
  });

  it('retries when the thread used just under half the budget and not when it used half', () => {
    for (const [usedMs, retried] of [
      [24.9, true],
      [25, false],
    ] as const) {
      let clock = 0;
      const calls: number[] = [];
      const runRegex: RegexRunner = (_regex, _nickname, timeoutMs) => {
        calls.push(timeoutMs);
        clock += usedMs;
        throw new RegexMatchTimeoutError();
      };

      expect(() => testRegexWithinBudget(/x/, 'x', 50, { now: () => clock, runRegex })).toThrow(
        RegexMatchTimeoutError,
      );
      expect(calls).toHaveLength(retried ? 2 : 1);
    }
  });

  it('gives up when the retry times out too', () => {
    const calls: number[] = [];
    expect(() =>
      testRegexWithinBudget(/x/, 'x', 50, {
        now: () => 0,
        runRegex: runnerTimingOut(2, true, calls),
      }),
    ).toThrow(RegexMatchTimeoutError);
    expect(calls).toEqual([50, 50]);
  });

  it('never gives the retry less than one millisecond', () => {
    let clock = 0;
    const calls: number[] = [];
    const runRegex: RegexRunner = (_regex, _nickname, timeoutMs) => {
      calls.push(timeoutMs);
      if (calls.length === 1) {
        clock += 0.2;
        throw new RegexMatchTimeoutError();
      }
      return false;
    };

    expect(testRegexWithinBudget(/x/, 'x', 1, { now: () => clock, runRegex })).toBe(false);
    expect(calls).toEqual([1, 1]);
  });

  it('rethrows an error that is not a timeout without a retry', () => {
    const calls: number[] = [];
    const runRegex: RegexRunner = (_regex, _nickname, timeoutMs) => {
      calls.push(timeoutMs);
      throw new TypeError('boom');
    };

    expect(() => testRegexWithinBudget(/x/, 'x', 50, { now: () => 0, runRegex })).toThrow(
      TypeError,
    );
    expect(calls).toEqual([50]);
  });

  it('measures a real pathological run in thread CPU time and gives up after one attempt', () => {
    const started = performance.now();
    expect(() =>
      testRegexWithinBudget(PATHOLOGICAL_REGEX, PATHOLOGICAL_NICKNAME, REGEX_MATCH_TIMEOUT_MS),
    ).toThrow(RegexMatchTimeoutError);
    // One 50 ms attempt, not two: a regex that burns its budget is not repeated.
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe('findBannedNameRuleMatchBounded', () => {
  const rule = (id: string, pattern: string, match_type: 'exact' | 'substring' | 'regex') => ({
    id,
    pattern,
    match_type,
    action: 'kick' as const,
    reason: null,
  });

  it('answers a plain rule before it reaches any regex rule', () => {
    const runRegex = runnerTimingOut(0, true);
    const rules = [rule('regex', 'bad.*', 'regex'), rule('plain', 'bad', 'substring')];

    expect(findBannedNameRuleMatchBounded(rules, 'badguy', { runRegex })?.id).toBe('plain');
  });

  it('steps over a plain rule that did not match on its way to the regex rules', () => {
    const rules = [rule('plain', 'zzz', 'exact'), rule('regex', '^bad', 'regex')];

    expect(findBannedNameRuleMatchBounded(rules, 'badguy')?.id).toBe('regex');
  });

  it('returns the first regex rule that matches', () => {
    const rules = [rule('first', '^zzz', 'regex'), rule('second', '^bad', 'regex')];

    expect(findBannedNameRuleMatchBounded(rules, 'badguy')?.id).toBe('second');
  });

  it('skips an empty, an unsafe and an invalid regex rule and reports no match', () => {
    const rules = [
      rule('empty', '   ', 'regex'),
      rule('unsafe', '(a+)+$', 'regex'),
      rule('invalid', '(', 'regex'),
    ];

    expect(findBannedNameRuleMatchBounded(rules, 'aaaa')).toBeNull();
  });

  it('reports a rule that timed out and still reaches the rules behind it', () => {
    const timedOut: string[] = [];
    const rules = [rule('slow', '^slow', 'regex'), rule('next', '^bad', 'regex')];
    let calls = 0;
    let clock = 0;
    const runRegex: RegexRunner = () => {
      calls += 1;
      if (calls === 1) throw new RegexMatchTimeoutError();
      return true;
    };

    const match = findBannedNameRuleMatchBounded(rules, 'badguy', {
      runRegex,
      regexTotalBudgetMs: 10_000,
      now: () => {
        clock += 60;
        return clock;
      },
      onRegexTimeout: (id) => timedOut.push(id),
    });

    expect(match?.id).toBe('next');
    expect(timedOut).toEqual(['slow']);
  });

  it('skips the remaining regex rules once the total budget is spent', () => {
    const timedOut: string[] = [];
    let clock = 0;
    const rules = [rule('late', '^bad', 'regex')];

    const match = findBannedNameRuleMatchBounded(rules, 'badguy', {
      regexTotalBudgetMs: 10,
      now: () => {
        clock += 10;
        return clock;
      },
      onRegexTimeout: (id) => timedOut.push(id),
    });

    expect(match).toBeNull();
    expect(timedOut).toEqual(['late']);
  });

  it('passes an error other than a timeout on to the caller', () => {
    const runRegex: RegexRunner = () => {
      throw new TypeError('boom');
    };

    expect(() =>
      findBannedNameRuleMatchBounded([rule('r', '^bad', 'regex')], 'badguy', { runRegex }),
    ).toThrow('boom');
  });
});
