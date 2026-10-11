import { validateBannedNamePattern } from '@squad/shared-config';
import { describe, expect, it, vi } from 'vitest';
import {
  findBannedNameRuleMatchBounded,
  REGEX_MATCH_TIMEOUT_MS,
  REGEX_TOTAL_BUDGET_MS,
} from '../src/lib/banned-name-check.js';

// Accepted by validateBannedNamePattern (15 optional atoms stay inside the
// backtracking score) yet ~130 ms against a 64-character nickname that almost
// matches: the worst case wave 1 bounded but did not remove.
const SLOW_BUT_ACCEPTED = `${'a?'.repeat(15)}${'a'.repeat(15)}b`;
const SLOW_NICK = `${'a'.repeat(63)}!`;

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
    const rules = [rule('slow', SLOW_BUT_ACCEPTED, 'regex'), rule('fast', '!$', 'regex')];

    const matched = findBannedNameRuleMatchBounded(rules, SLOW_NICK, {
      onRegexTimeout,
      regexTimeoutMs: 5,
    });

    expect(matched?.id).toBe('fast');
    expect(onRegexTimeout).toHaveBeenCalledExactlyOnceWith('slow');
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

  it('keeps the production budgets in line with the log-ingest matcher', () => {
    expect(REGEX_MATCH_TIMEOUT_MS).toBe(50);
    expect(REGEX_TOTAL_BUDGET_MS).toBe(150);
  });
});
