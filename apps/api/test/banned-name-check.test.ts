import { validateBannedNamePattern } from '@squad/shared-config';
import {
  findBannedNameRuleMatchBounded,
  REGEX_MATCH_TIMEOUT_MS,
  REGEX_TOTAL_BUDGET_MS,
  RegexMatchTimeoutError,
  type RegexRunner,
} from '@squad/shared-config/bounded-regex';
import { describe, expect, it, vi } from 'vitest';

// Accepted by validateBannedNamePattern (15 optional atoms stay inside the
// backtracking score) yet the most backtracking an accepted pattern does
// against a nickname that almost matches: the worst case wave 1 bounded but
// did not remove.
const SLOW_BUT_ACCEPTED = `${'a?'.repeat(15)}${'a'.repeat(15)}b`;
const SLOW_NICK = `${'a'.repeat(63)}!`;
// Against a 64-character nickname the slow pattern costs about 60 ms on its
// first, interpreted run and about 10 ms once V8 has compiled it natively, so
// whether it beats the 50 ms budget depends on the host and on what ran before.
// The real-sandbox test uses a long nickname (about 4 s of native backtracking
// here, linear in its length) so the work exceeds the production budgets on
// any host. The route caps nicknames at 64 characters; the bounded matcher
// itself does not.
const VERY_SLOW_NICK = `${'a'.repeat(20_000)}!`;

type Rule = Parameters<typeof findBannedNameRuleMatchBounded>[0][number];

function rule(id: string, pattern: string, match_type: Rule['match_type']): Rule {
  return { id, pattern, match_type, action: 'kick', reason: null };
}

describe('findBannedNameRuleMatchBounded', () => {
  it('uses the pathological pattern the API still accepts', () => {
    expect(validateBannedNamePattern(SLOW_BUT_ACCEPTED, 'regex')).toEqual({ ok: true });
  });

  it('matches like findBannedNameRuleMatch: exact, then substring, then regex, first wins', () => {
    const rules = [
      rule('re', '^bad', 'regex'),
      rule('sub', 'ad', 'substring'),
      rule('ex', 'badplayer', 'exact'),
    ];
    expect(findBannedNameRuleMatchBounded(rules, 'BadPlayer')?.id).toBe('ex');
    expect(findBannedNameRuleMatchBounded(rules.slice(0, 2), 'BadPlayer')?.id).toBe('sub');
    expect(findBannedNameRuleMatchBounded(rules.slice(0, 1), 'BadPlayer')?.id).toBe('re');
    expect(findBannedNameRuleMatchBounded(rules, 'Clean')).toBeNull();
  });

  it('never matches an unsafe or invalid regex rule', () => {
    const rules = [rule('unsafe', '(a+)+b', 'regex'), rule('invalid', '(', 'regex')];
    expect(findBannedNameRuleMatchBounded(rules, 'aab(')).toBeNull();
  });

  it('treats a regex rule that exceeds its budget as not matching and keeps checking the rest', () => {
    const onRegexTimeout = vi.fn();
    const calls: Array<[string, number]> = [];
    let clock = 0;
    const runRegex: RegexRunner = (regex, nickname, timeoutMs) => {
      calls.push([regex.source, timeoutMs]);
      if (regex.source !== SLOW_BUT_ACCEPTED) return regex.test(nickname);
      clock += timeoutMs;
      throw new RegexMatchTimeoutError();
    };
    const rules = [
      rule('slow', SLOW_BUT_ACCEPTED, 'regex'),
      rule('fast', '!$', 'regex'),
      rule('later', '^a', 'regex'),
    ];

    const matched = findBannedNameRuleMatchBounded(rules, SLOW_NICK, {
      onRegexTimeout,
      now: () => clock,
      runRegex,
    });

    expect(matched?.id).toBe('fast');
    expect(onRegexTimeout).toHaveBeenCalledExactlyOnceWith('slow');
    expect(calls).toEqual([
      [SLOW_BUT_ACCEPTED, REGEX_MATCH_TIMEOUT_MS],
      ['!$', REGEX_MATCH_TIMEOUT_MS],
    ]);
  });

  it('retries a rule that timed out while the process barely ran, so a pause does not let a banned name through', () => {
    const onRegexTimeout = vi.fn();
    const timeouts: number[] = [];
    const runRegex: RegexRunner = (regex, nickname, timeoutMs) => {
      timeouts.push(timeoutMs);
      if (timeouts.length === 1) throw new RegexMatchTimeoutError();
      return regex.test(nickname);
    };

    const matched = findBannedNameRuleMatchBounded([rule('ban', '!$', 'regex')], SLOW_NICK, {
      onRegexTimeout,
      now: () => 0,
      runRegex,
    });

    expect(matched?.id).toBe('ban');
    expect(onRegexTimeout).not.toHaveBeenCalled();
    expect(timeouts).toEqual([REGEX_MATCH_TIMEOUT_MS, REGEX_MATCH_TIMEOUT_MS]);
  });

  it('caps a rule at the rounded-up remaining total budget when that is below the per-rule budget', () => {
    let clock = 0;
    const timeouts: number[] = [];
    const runRegex: RegexRunner = (_regex, _nickname, timeoutMs) => {
      timeouts.push(timeoutMs);
      clock += 129.6;
      return false;
    };
    const rules = [rule('first', '^x', 'regex'), rule('second', '^y', 'regex')];

    findBannedNameRuleMatchBounded(rules, SLOW_NICK, { now: () => clock, runRegex });

    expect(timeouts).toEqual([REGEX_MATCH_TIMEOUT_MS, Math.ceil(REGEX_TOTAL_BUDGET_MS - 129.6)]);
  });

  it('skips and reports, in order, the regex rules left once a rule spends the total budget', () => {
    let clock = 1_000;
    const onRegexTimeout = vi.fn();
    const ran: string[] = [];
    const runRegex: RegexRunner = (regex) => {
      ran.push(regex.source);
      clock += REGEX_TOTAL_BUDGET_MS;
      throw new RegexMatchTimeoutError();
    };
    const rules = [
      rule('hog', SLOW_BUT_ACCEPTED, 'regex'),
      rule('second', '!$', 'regex'),
      rule('third', '^a', 'regex'),
    ];

    const matched = findBannedNameRuleMatchBounded(rules, SLOW_NICK, {
      onRegexTimeout,
      now: () => clock,
      runRegex,
    });

    expect(matched).toBeNull();
    expect(ran).toEqual([SLOW_BUT_ACCEPTED]);
    expect(onRegexTimeout.mock.calls.map(([id]) => id)).toEqual(['hog', 'second', 'third']);
  });

  it('rethrows a runner error that is not a timeout', () => {
    const runRegex: RegexRunner = () => {
      throw new TypeError('boom');
    };
    expect(() =>
      findBannedNameRuleMatchBounded([rule('r', '^a', 'regex')], SLOW_NICK, { runRegex }),
    ).toThrow(TypeError);
  });

  it('skips the regex rules, reporting each, once the total budget is spent', () => {
    const onRegexTimeout = vi.fn();
    const rules = [rule('first', '!$', 'regex'), rule('second', '^a', 'regex')];

    const matched = findBannedNameRuleMatchBounded(rules, SLOW_NICK, {
      onRegexTimeout,
      regexTotalBudgetMs: 0,
    });

    expect(matched).toBeNull();
    expect(onRegexTimeout.mock.calls.map(([id]) => id)).toEqual(['first', 'second']);
  });

  it('interrupts a pathological accepted rule in the real vm sandbox on the production budgets', () => {
    const onRegexTimeout = vi.fn();

    const started = performance.now();
    const matched = findBannedNameRuleMatchBounded(
      [rule('slow', SLOW_BUT_ACCEPTED, 'regex')],
      VERY_SLOW_NICK,
      { onRegexTimeout },
    );
    const elapsedMs = performance.now() - started;

    expect(matched).toBeNull();
    expect(onRegexTimeout).toHaveBeenCalledExactlyOnceWith('slow');
    // Unbounded, this run backtracks for seconds; the bound only proves it was
    // cut short, leaving room for a late watchdog on a loaded host.
    expect(elapsedMs).toBeLessThan(2_000);
  });

  it('keeps the production budgets in line with the log-ingest matcher', () => {
    expect(REGEX_MATCH_TIMEOUT_MS).toBe(50);
    expect(REGEX_TOTAL_BUDGET_MS).toBe(150);
  });
});

describe('findBannedNameRuleMatchBounded rule normalisation (parity with the log-ingest worker)', () => {
  it('trims a stored pattern before matching, like the worker', () => {
    expect(findBannedNameRuleMatchBounded([rule('ex', ' badname ', 'exact')], 'BadName')?.id).toBe(
      'ex',
    );
    expect(findBannedNameRuleMatchBounded([rule('re', ' ^bad ', 'regex')], 'badname')?.id).toBe(
      're',
    );
  });

  it('ignores a whitespace-only pattern and one longer than the pattern limit', () => {
    expect(findBannedNameRuleMatchBounded([rule('ws', '   ', 'substring')], 'a b')).toBeNull();
    const tooLong = 'a'.repeat(257);
    expect(findBannedNameRuleMatchBounded([rule('long', tooLong, 'exact')], tooLong)).toBeNull();
  });
});
