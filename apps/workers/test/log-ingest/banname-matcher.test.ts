import { RegexMatchTimeoutError, type RegexRunner } from '@squad/shared-config/bounded-regex';
import { describe, expect, it, vi } from 'vitest';
import {
  type BannedNameRuleRow,
  compileBannedNameRules,
  matchBannedNickname,
  REGEX_MATCH_TIMEOUT_MS,
  REGEX_TOTAL_BUDGET_MS,
} from '../../src/log-ingest/banname/matcher.js';

function rule(overrides: Partial<BannedNameRuleRow> & { id: string }): BannedNameRuleRow {
  return {
    pattern: 'cheater',
    matchType: 'substring',
    reason: null,
    action: 'kick',
    ...overrides,
  };
}

describe('compileBannedNameRules + matchBannedNickname', () => {
  it('returns null when there are no rules', () => {
    expect(matchBannedNickname('AnyName', compileBannedNameRules([]))).toBeNull();
  });

  it('returns null when no rule matches', () => {
    const compiled = compileBannedNameRules([
      rule({ id: 'r1', pattern: 'hacker', matchType: 'substring' }),
    ]);
    expect(matchBannedNickname('LegitPlayer', compiled)).toBeNull();
  });

  it('matches an exact rule case-insensitively', () => {
    const compiled = compileBannedNameRules([
      rule({ id: 'r1', pattern: 'BadName', matchType: 'exact' }),
    ]);
    expect(matchBannedNickname('badname', compiled)).toMatchObject({
      ruleId: 'r1',
      matchType: 'exact',
    });
    expect(matchBannedNickname('badnameX', compiled)).toBeNull();
  });

  it('matches a substring rule case-insensitively', () => {
    const compiled = compileBannedNameRules([
      rule({ id: 'r1', pattern: 'hack', matchType: 'substring' }),
    ]);
    expect(matchBannedNickname('ProHACKer', compiled)).toMatchObject({ ruleId: 'r1' });
  });

  it('matches a regex rule case-insensitively', () => {
    const compiled = compileBannedNameRules([
      rule({ id: 'r1', pattern: '^\\[admin\\]', matchType: 'regex' }),
    ]);
    expect(matchBannedNickname('[ADMIN]Bob', compiled)).toMatchObject({ ruleId: 'r1' });
    expect(matchBannedNickname('Bob[admin]', compiled)).toBeNull();
  });

  it('prefers an exact match over a substring rule that also matches', () => {
    const compiled = compileBannedNameRules([
      rule({ id: 'substring-rule', pattern: 'cheat', matchType: 'substring' }),
      rule({ id: 'exact-rule', pattern: 'cheater', matchType: 'exact' }),
    ]);
    expect(matchBannedNickname('cheater', compiled)).toMatchObject({ ruleId: 'exact-rule' });
  });

  it('prefers a substring match over a regex rule that also matches', () => {
    const compiled = compileBannedNameRules([
      rule({ id: 'regex-rule', pattern: 'ch.*ter', matchType: 'regex' }),
      rule({ id: 'substring-rule', pattern: 'cheater', matchType: 'substring' }),
    ]);
    expect(matchBannedNickname('cheater', compiled)).toMatchObject({ ruleId: 'substring-rule' });
  });

  it('returns the first match within a tier in compile (creation) order', () => {
    const compiled = compileBannedNameRules([
      rule({ id: 'first', pattern: 'cheat', matchType: 'substring' }),
      rule({ id: 'second', pattern: 'cheater', matchType: 'substring' }),
    ]);
    expect(matchBannedNickname('cheater', compiled)).toMatchObject({ ruleId: 'first' });
  });

  // Audit #115 — a rule stored before the API refused unsafe regexes must not
  // be able to stall ingestion on a crafted nickname.
  it('drops a catastrophically backtracking regex rule', () => {
    const compiled = compileBannedNameRules([
      rule({ id: 'redos', pattern: '(a+)+$', matchType: 'regex' }),
    ]);
    expect(compiled).toHaveLength(0);
    expect(matchBannedNickname(`${'a'.repeat(24)}!`, compiled)).toBeNull();
  });

  it('drops an invalid regex pattern silently instead of throwing', () => {
    expect(() =>
      compileBannedNameRules([rule({ id: 'r1', pattern: '(unterminated', matchType: 'regex' })]),
    ).not.toThrow();
    const compiled = compileBannedNameRules([
      rule({ id: 'r1', pattern: '(unterminated', matchType: 'regex' }),
    ]);
    expect(matchBannedNickname('(unterminated', compiled)).toBeNull();
  });

  it('drops a catastrophic-backtracking regex rule instead of running it (#52)', () => {
    const compiled = compileBannedNameRules([
      rule({ id: 'redos', pattern: '(a|aa)+$', matchType: 'regex' }),
    ]);
    expect(compiled).toHaveLength(0);
    expect(matchBannedNickname('aaaa', compiled)).toBeNull();
  });

  it('drops an empty or over-length pattern', () => {
    const compiled = compileBannedNameRules([
      rule({ id: 'empty', pattern: '', matchType: 'substring' }),
      rule({ id: 'toolong', pattern: 'x'.repeat(257), matchType: 'substring' }),
    ]);
    expect(matchBannedNickname('x'.repeat(300), compiled)).toBeNull();
  });

  it('folds full-width and invisible characters for exact and substring rules (API parity)', () => {
    const compiled = compileBannedNameRules([
      rule({ id: 'exact', pattern: 'admin', matchType: 'exact' }),
      rule({ id: 'substring', pattern: 'hack', matchType: 'substring' }),
    ]);
    expect(matchBannedNickname('ＡＤＭＩＮ', compiled)).toMatchObject({ ruleId: 'exact' });
    expect(matchBannedNickname('ad\u200Bmin', compiled)).toMatchObject({ ruleId: 'exact' });
    expect(matchBannedNickname('pro-h\u2060ack', compiled)).toMatchObject({ ruleId: 'substring' });
  });

  it('runs Unicode property escapes in regex rules', () => {
    const compiled = compileBannedNameRules([
      rule({ id: 'cyrillic', pattern: '^\\p{Script=Cyrillic}+$', matchType: 'regex' }),
    ]);
    expect(matchBannedNickname('Админ', compiled)).toMatchObject({ ruleId: 'cyrillic' });
    expect(matchBannedNickname('Admin', compiled)).toBeNull();
  });

  it('carries the rule reason and action through to the match', () => {
    const compiled = compileBannedNameRules([
      rule({
        id: 'r1',
        pattern: 'toxic',
        matchType: 'substring',
        reason: 'toxicity',
        action: 'alert',
      }),
    ]);
    expect(matchBannedNickname('toxicPlayer', compiled)).toEqual({
      ruleId: 'r1',
      matchType: 'substring',
      reason: 'toxicity',
      action: 'alert',
    });
  });
});

describe('catastrophic-backtracking regex rules (#62)', () => {
  // Two layers guard the event loop: the static screen (audit #115,
  // `isSafeBannedNameRegex`) drops exponential shapes such as `^(a|a)*$` and
  // long flat chains such as `a*a*a*a*b` at compile time, and the vm timeout
  // (#62) is the backstop for what the screen allows. `a*a*a*b` passes the
  // screen (three overlapping repeats) but backtracks polynomially (~n^4
  // unanchored). Log lines do not cap a nickname; at 250 characters one run
  // takes seconds on any host, about a hundred times the production budget.
  const slowPattern = 'a*a*a*b';
  const evilNickname = `${'a'.repeat(250)}!`;

  it('drops exponential-backtracking rules at compile time', () => {
    const compiled = compileBannedNameRules([
      rule({ id: 'evil', pattern: '^(a|a)*$', matchType: 'regex' }),
    ]);

    expect(compiled).toHaveLength(0);
  });

  it('drops a flat chain of overlapping repeats at compile time', () => {
    const compiled = compileBannedNameRules([
      rule({ id: 'evil', pattern: `${'a*'.repeat(40)}b`, matchType: 'regex' }),
    ]);

    expect(compiled).toHaveLength(0);
  });

  it('interrupts a runaway regex rule in the real vm sandbox on the production budgets', () => {
    const compiled = compileBannedNameRules([
      rule({ id: 'evil', pattern: slowPattern, matchType: 'regex' }),
      rule({ id: 'bang', pattern: '!$', matchType: 'regex' }),
    ]);
    const timedOut: string[] = [];

    const started = performance.now();
    const result = matchBannedNickname(evilNickname, compiled, {
      onRegexTimeout: (id) => timedOut.push(id),
    });
    const elapsedMs = performance.now() - started;

    expect(result).toMatchObject({ ruleId: 'bang' });
    expect(timedOut).toEqual(['evil']);
    // Unbounded, the first rule backtracks for seconds; the bound only proves
    // it was cut short, leaving room for a late watchdog on a loaded host.
    expect(elapsedMs).toBeLessThan(2_000);
  });
});

// The budget tests drive the matcher with an injected clock and regex runner
// so that they do not depend on host speed, load or run order (#207).
describe('regex budgets with an injected clock and runner', () => {
  const slowId = 'slow';

  /** A runner whose `slowPattern` rules burn their whole budget on `clock`. */
  function budgetBurningRunner(clock: { ms: number }, timeoutsSeen: number[] = []): RegexRunner {
    return (regex, nickname, timeoutMs) => {
      timeoutsSeen.push(timeoutMs);
      if (regex.source !== 'a*a*a*b') return regex.test(nickname);
      clock.ms += timeoutMs;
      throw new RegexMatchTimeoutError();
    };
  }

  it('treats a regex rule that exceeds its budget as not matching', () => {
    const clock = { ms: 0 };
    const compiled = compileBannedNameRules([
      rule({ id: slowId, pattern: 'a*a*a*b', matchType: 'regex' }),
    ]);

    const result = matchBannedNickname('aaaa!', compiled, {
      now: () => clock.ms,
      runRegex: budgetBurningRunner(clock),
    });

    expect(result).toBeNull();
  });

  it('reports the rule that timed out so an operator can fix it', () => {
    const clock = { ms: 0 };
    const compiled = compileBannedNameRules([
      rule({ id: slowId, pattern: 'a*a*a*b', matchType: 'regex' }),
    ]);
    const onRegexTimeout = vi.fn();

    matchBannedNickname('aaaa!', compiled, {
      onRegexTimeout,
      now: () => clock.ms,
      runRegex: budgetBurningRunner(clock),
    });

    expect(onRegexTimeout).toHaveBeenCalledExactlyOnceWith(slowId);
  });

  it('still evaluates the rules after a runaway regex rule', () => {
    const clock = { ms: 0 };
    const compiled = compileBannedNameRules([
      rule({ id: slowId, pattern: 'a*a*a*b', matchType: 'regex' }),
      rule({ id: 'bang', pattern: '!$', matchType: 'regex' }),
    ]);

    const result = matchBannedNickname('aaaa!', compiled, {
      now: () => clock.ms,
      runRegex: budgetBurningRunner(clock),
    });

    expect(result).toMatchObject({ ruleId: 'bang' });
  });

  // Regression: every slow regex rule got its own full timeout, so N slow rules
  // blocked the event loop for N x 50 ms on each connect.
  it('caps the CPU time all regex rules together may take for one nickname', () => {
    const slowRuleCount = 12;
    const clock = { ms: 0 };
    const compiled = compileBannedNameRules(
      Array.from({ length: slowRuleCount }, (_, n) =>
        rule({ id: `evil-${n}`, pattern: 'a*a*a*b', matchType: 'regex' }),
      ),
    );
    const timedOut: string[] = [];
    const timeoutsSeen: number[] = [];

    const result = matchBannedNickname('aaaa!', compiled, {
      onRegexTimeout: (id) => timedOut.push(id),
      now: () => clock.ms,
      runRegex: budgetBurningRunner(clock, timeoutsSeen),
    });

    expect(result).toBeNull();
    expect(timeoutsSeen).toEqual(
      Array.from(
        { length: REGEX_TOTAL_BUDGET_MS / REGEX_MATCH_TIMEOUT_MS },
        () => REGEX_MATCH_TIMEOUT_MS,
      ),
    );
    expect(clock.ms).toBe(REGEX_TOTAL_BUDGET_MS);
    expect(timedOut).toEqual(Array.from({ length: slowRuleCount }, (_, n) => `evil-${n}`));
  });

  it('caps a rule at the rounded-up remaining total budget', () => {
    let clock = 0;
    const timeoutsSeen: number[] = [];
    const runRegex: RegexRunner = (_regex, _nickname, timeoutMs) => {
      timeoutsSeen.push(timeoutMs);
      clock += 129.6;
      return false;
    };
    const compiled = compileBannedNameRules([
      rule({ id: 'first', pattern: '^x', matchType: 'regex' }),
      rule({ id: 'second', pattern: '^y', matchType: 'regex' }),
    ]);

    matchBannedNickname('aaaa!', compiled, { now: () => clock, runRegex });

    expect(timeoutsSeen).toEqual([
      REGEX_MATCH_TIMEOUT_MS,
      Math.ceil(REGEX_TOTAL_BUDGET_MS - 129.6),
    ]);
  });

  // Regression (#207 follow-up): the vm deadline is wall-clock, so a process
  // paused longer than the budget made a legitimate rule time out and a banned
  // name was let through. A timeout after the thread barely ran is retried.
  it('does not let a banned name through when the process was paused during the match', () => {
    const calls: number[] = [];
    const runRegex: RegexRunner = (regex, nickname, timeoutMs) => {
      calls.push(timeoutMs);
      if (calls.length === 1) throw new RegexMatchTimeoutError();
      return regex.test(nickname);
    };
    const compiled = compileBannedNameRules([
      rule({ id: 'ban', pattern: '^\\[admin\\]', matchType: 'regex' }),
    ]);
    const onRegexTimeout = vi.fn();

    const result = matchBannedNickname('[admin]Bob', compiled, {
      onRegexTimeout,
      now: () => 0,
      runRegex,
    });

    expect(result).toMatchObject({ ruleId: 'ban' });
    expect(onRegexTimeout).not.toHaveBeenCalled();
    expect(calls).toEqual([REGEX_MATCH_TIMEOUT_MS, REGEX_MATCH_TIMEOUT_MS]);
  });

  it('skips the regex rules, reporting each, once the CPU budget is spent', () => {
    const clock = { ms: 0 };
    const compiled = compileBannedNameRules([
      rule({ id: 'hog', pattern: 'a*a*a*b', matchType: 'regex' }),
      rule({ id: 'second', pattern: '!$', matchType: 'regex' }),
    ]);
    const onRegexTimeout = vi.fn();
    const runRegex: RegexRunner = () => {
      clock.ms += REGEX_TOTAL_BUDGET_MS;
      throw new RegexMatchTimeoutError();
    };

    const result = matchBannedNickname('aaaa!', compiled, {
      onRegexTimeout,
      now: () => clock.ms,
      runRegex,
    });

    expect(result).toBeNull();
    expect(onRegexTimeout.mock.calls.map(([id]) => id)).toEqual(['hog', 'second']);
  });

  it('rethrows a runner error that is not a timeout', () => {
    const compiled = compileBannedNameRules([rule({ id: 'r', pattern: '^a', matchType: 'regex' })]);
    const runRegex: RegexRunner = () => {
      throw new TypeError('boom');
    };

    expect(() => matchBannedNickname('abc', compiled, { runRegex })).toThrow(TypeError);
  });
});

describe('rule normalisation shared with the API check', () => {
  it('trims a stored pattern and drops whitespace-only or over-long ones', () => {
    const compiled = compileBannedNameRules([
      rule({ id: 'ws', pattern: '   ', matchType: 'substring' }),
      rule({ id: 'long', pattern: 'a'.repeat(257), matchType: 'exact' }),
      rule({ id: 'trimmed', pattern: ' badname ', matchType: 'exact' }),
    ]);
    expect(matchBannedNickname('a b', compiled)).toBeNull();
    expect(matchBannedNickname('a'.repeat(257), compiled)).toBeNull();
    expect(matchBannedNickname('BadName', compiled)).toMatchObject({ ruleId: 'trimmed' });
  });
});
