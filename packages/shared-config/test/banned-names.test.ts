import { describe, expect, it, vi } from 'vitest';
import {
  BANNED_NAME_ACTIONS,
  BANNED_NAME_MATCH_TYPES,
  BANNED_NAME_NICK_MAX,
  BANNED_NAME_PATTERN_MAX,
  type BannedNameRuleForMatch,
  createBannedNameRegex,
  findBannedNameRuleMatch,
  foldBannedNameText,
  isBannedNameAction,
  isBannedNameMatchType,
  isSafeBannedNameRegex,
  matchBannedName,
  validateBannedNamePattern,
} from '../src/banned-names.js';

describe('banned-names constants + guards', () => {
  it('exposes the fixed match-type and action vocabularies', () => {
    expect(BANNED_NAME_MATCH_TYPES).toEqual(['exact', 'substring', 'regex']);
    expect(BANNED_NAME_ACTIONS).toEqual(['kick', 'alert']);
    expect(BANNED_NAME_PATTERN_MAX).toBe(256);
  });

  it('isBannedNameMatchType accepts known types and rejects others', () => {
    expect(isBannedNameMatchType('exact')).toBe(true);
    expect(isBannedNameMatchType('regex')).toBe(true);
    expect(isBannedNameMatchType('glob')).toBe(false);
  });

  it('isBannedNameAction accepts known actions and rejects others', () => {
    expect(isBannedNameAction('kick')).toBe(true);
    expect(isBannedNameAction('alert')).toBe(true);
    expect(isBannedNameAction('ban')).toBe(false);
  });
});

describe('validateBannedNamePattern', () => {
  it('rejects an empty pattern', () => {
    expect(validateBannedNamePattern('', 'exact')).toEqual({ ok: false, error: 'pattern_empty' });
  });

  it('rejects an over-long pattern', () => {
    const result = validateBannedNamePattern('a'.repeat(BANNED_NAME_PATTERN_MAX + 1), 'substring');
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.error).toContain('pattern_too_long');
  });

  it('accepts a valid regex pattern', () => {
    expect(validateBannedNamePattern('^admin\\d+$', 'regex')).toEqual({ ok: true });
  });

  it('rejects an invalid regex with the compiler error message', () => {
    const result = validateBannedNamePattern('(unterminated', 'regex');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.length).toBeGreaterThan(0);
  });

  it('rejects catastrophic-backtracking regex patterns (#52 finding 1155)', () => {
    for (const evil of ['(a+)+$', '(a|aa)+$']) {
      expect(validateBannedNamePattern(evil, 'regex'), evil).toEqual({
        ok: false,
        error: 'pattern_unsafe_regex',
      });
    }
  });

  it('accepts a non-regex pattern of allowed length', () => {
    expect(validateBannedNamePattern('BadName', 'exact')).toEqual({ ok: true });
  });
});

// A regex with nested or alternating repetition backtracks
// exponentially on a crafted nickname and blocks the API event loop.
describe('isSafeBannedNameRegex', () => {
  it.each([
    '(a+)+$',
    '(a*)*b',
    '(\\w+\\s?)*$',
    '(a?){20}a{20}',
    '(a|aa)+$',
    '(?:x+y?)+z',
    '((ab)+c)*',
    '(.*a){12}',
    '(a)\\1',
    '(?<n>a)\\k<n>',
    '(a{2,}){2}',
    '(a){2,}b|c)',
    'a)',
  ])('refuses %s', (pattern) => {
    expect(isSafeBannedNameRegex(pattern)).toBe(false);
  });

  it.each([
    '^\\[TAG\\].*',
    'admin\\d+',
    '(foo|bar)',
    '^(bad){2}$',
    '[a-z]+[0-9]*',
    '(\\(x+\\))',
    '[(+*)]+',
    '\\(a+\\)+',
    'a{3}',
    'a{2,}',
    'a{2,5}',
    'a{x',
    'a+?',
    '[^a-z]+',
    '[\\]x]+',
    'ab\\',
  ])('accepts %s', (pattern) => {
    expect(isSafeBannedNameRegex(pattern)).toBe(true);
  });

  it('makes validateBannedNamePattern refuse an unsafe regex', () => {
    expect(validateBannedNamePattern('(a+)+$', 'regex')).toEqual({
      ok: false,
      error: 'pattern_unsafe_regex',
    });
    expect(validateBannedNamePattern('(a+)+$', 'substring')).toEqual({ ok: true });
  });

  it('never runs a stored unsafe regex, so a crafted nickname cannot stall matching', () => {
    const regexTest = vi.spyOn(RegExp.prototype, 'test');
    try {
      expect(matchBannedName('(a+)+$', 'regex', `${'a'.repeat(24)}!`)).toBe(false);
      expect(regexTest).not.toHaveBeenCalled();
    } finally {
      regexTest.mockRestore();
    }
  });

  it('caps a checked nickname well above the Steam 32-character name limit', () => {
    expect(BANNED_NAME_NICK_MAX).toBe(64);
  });
});

// Flat chains need no repeated group: `a*a*…a*b` hung the API for >20 s on a
// 16-character nickname, `(?:a|aa)` × 24 for ~40 s on 64 characters.
describe('isSafeBannedNameRegex flat backtracking chains', () => {
  it.each([
    ['40 overlapping stars', `${'a*'.repeat(40)}b`],
    ['four overlapping stars', 'a*a*a*a*b'],
    ['four dot-stars', '.*.*.*.*x'],
    ['four overlapping bounded repeats', `${'a{0,64}'.repeat(4)}b`],
    ['overlapping classes', '[a-c]+[b-d]+[c-e]+[a-e]+!'],
    ['case-folded overlap', 'A+a+A+a+b'],
    ['digits overlap \\w', '\\w+\\d+\\w+\\d+!'],
    ['hex escape overlaps its literal', '\\x61+a+\\x61+a+b'],
    ['unicode property overlaps', '\\p{L}+x+\\p{L}+x+!'],
    ['optional chain', `${'a?'.repeat(24)}${'a'.repeat(24)}`],
    ['alternation groups in sequence', `${'(?:a|aa)'.repeat(20)}b`],
    ['repeats plus alternation groups', `${'(?:a|aa)'.repeat(6)}.*.*b`],
    ['class range starting at an escape', '[\\--/]+[\\--/]+[\\--/]+[\\--/]+!'],
    ['class range ending at an escape', '[+-\\-]+[+-\\-]+[+-\\-]+[+-\\-]+!'],
    ['class range wider than the enumeration limit', '[a-я]+[a-я]+[a-я]+[a-я]+!'],
  ])('refuses %s', (_label, pattern) => {
    expect(() => new RegExp(pattern, 'iu')).not.toThrow();
    expect(isSafeBannedNameRegex(pattern)).toBe(false);
    expect(validateBannedNamePattern(pattern, 'regex')).toEqual({
      ok: false,
      error: 'pattern_unsafe_regex',
    });
  });

  it.each([
    '^admin$',
    '(?:a|@)dm[i1!]n',
    'n+[i1!|]+g+[e3]+r+',
    'h[i1]tl[e3]r',
    '.*hitler.*',
    '.*foo.*bar.*',
    '^.*(?:admin|админ).*$',
    '^\\[.*\\].*admin',
    '\\p{Script=Cyrillic}{3,}',
    '[0-9]{5,}',
    '^.{0,2}$',
    '(?:discord\\.gg|t\\.me)/\\w+',
    '^\\s*$',
    '^[^a-zA-Zа-яА-Я0-9]+$',
    '(?:fuck|shit|bitch|cunt|whore|slut|nigger|faggot|retard|hitler|nazi|zov)',
    '\\b[zз][oо0][vв]\\b',
    '[\\u200B-\\u200F]',
    'adm[i1]n\\d+',
    'admin|moderator|owner',
  ])('accepts the realistic rule %s', (pattern) => {
    expect(isSafeBannedNameRegex(pattern)).toBe(true);
    expect(validateBannedNamePattern(pattern, 'regex')).toEqual({ ok: true });
  });

  it('keeps every accepted worst case fast on a maximum-length nickname', () => {
    const worstAccepted = [
      'a*a*a*b',
      '.*.*.*x',
      `${'a?'.repeat(15)}${'a'.repeat(15)}b`,
      `${'(?:a|aa)'.repeat(12)}b`,
    ];
    for (const pattern of worstAccepted) {
      expect(isSafeBannedNameRegex(pattern), pattern).toBe(true);
      // CPU time of this thread, not wall time: the match is bounded work (~120 ms at worst on an
      // idle core), and a loaded host that deschedules the process stretches the wall clock
      // without any extra backtracking, while a regex that is actually catastrophic burns CPU
      // for minutes and crosses the bound however the host is loaded.
      const cpuBefore = process.threadCpuUsage();
      matchBannedName(pattern, 'regex', 'a'.repeat(BANNED_NAME_NICK_MAX));
      const cpu = process.threadCpuUsage(cpuBefore);
      expect((cpu.user + cpu.system) / 1_000, pattern).toBeLessThan(1_000);
    }
  });
});

describe('banned-name regex Unicode mode', () => {
  it('runs Unicode property escapes, which never match without the u flag', () => {
    expect(matchBannedName('^\\p{Script=Cyrillic}+$', 'regex', 'Админ')).toBe(true);
    expect(matchBannedName('^\\p{Script=Cyrillic}+$', 'regex', 'Admin')).toBe(false);
  });

  it('keeps legacy patterns that are only valid without the u flag', () => {
    expect(validateBannedNamePattern('admin\\-\\d', 'regex')).toEqual({ ok: true });
    expect(matchBannedName('admin\\-\\d', 'regex', 'ADMIN-7')).toBe(true);
    expect(createBannedNameRegex('admin\\-\\d')?.flags).toBe('i');
    expect(createBannedNameRegex('admin\\d')?.flags).toBe('iu');
  });

  it('refuses an unsafe or invalid pattern in createBannedNameRegex', () => {
    expect(createBannedNameRegex('(a+)+$')).toBeNull();
    expect(createBannedNameRegex('[unclosed')).toBeNull();
  });
});

describe('foldBannedNameText', () => {
  it('folds full-width letters, strips invisible characters and lower-cases', () => {
    expect(foldBannedNameText('ＡＤＭＩＮ')).toBe('admin');
    expect(foldBannedNameText('ad\u200Bm\u200Din\uFEFF')).toBe('admin');
    expect(foldBannedNameText('Ад\u00ADмин')).toBe('админ');
  });

  it('makes exact and substring rules see through the folding', () => {
    expect(matchBannedName('admin', 'exact', 'ＡＤＭＩＮ')).toBe(true);
    expect(matchBannedName('admin', 'exact', 'ad\u200Bmin')).toBe(true);
    expect(matchBannedName('ＨＡＣＫ', 'substring', 'pro-hack-er')).toBe(true);
    expect(matchBannedName('hack', 'substring', 'proh\u2060acker')).toBe(true);
  });

  it('never lets a pattern made only of invisible characters match every nickname', () => {
    expect(matchBannedName('\u200B', 'substring', 'anyone')).toBe(false);
  });

  it('leaves regex rules on the raw nickname so they can target invisible characters', () => {
    expect(matchBannedName('[\\u200B-\\u200F]', 'regex', 'ad\u200Bmin')).toBe(true);
    expect(matchBannedName('[\\u200B-\\u200F]', 'regex', 'admin')).toBe(false);
  });
});

describe('matchBannedName', () => {
  it('treats a regex that does not compile as no match', () => {
    expect(matchBannedName('[unclosed', 'regex', 'anything')).toBe(false);
  });

  it('never matches an empty pattern', () => {
    expect(matchBannedName('', 'exact', 'anything')).toBe(false);
  });

  it('matches exact case-insensitively', () => {
    expect(matchBannedName('Cheater', 'exact', 'cheater')).toBe(true);
    expect(matchBannedName('Cheater', 'exact', 'cheaterX')).toBe(false);
  });

  it('matches substring case-insensitively', () => {
    expect(matchBannedName('hack', 'substring', 'proHACKer')).toBe(true);
    expect(matchBannedName('hack', 'substring', 'legit')).toBe(false);
  });

  it('matches a valid regex', () => {
    expect(matchBannedName('^\\[ADMIN\\]', 'regex', '[ADMIN]Bob')).toBe(true);
    expect(matchBannedName('^\\[ADMIN\\]', 'regex', 'Bob')).toBe(false);
  });

  it('matches regex case-insensitively (parity with the log-ingest worker matcher)', () => {
    expect(matchBannedName('BadWord', 'regex', 'thisisabadwordhere')).toBe(true);
    expect(matchBannedName('^admin', 'regex', 'ADMIN_Bob')).toBe(true);
  });

  it('never evaluates a catastrophic-backtracking regex (#52 finding 1155)', () => {
    // A rule stored before validation tightened must not run: it would match
    // here, and on a longer non-matching nick it would block the event loop.
    expect(matchBannedName('(a+)+$', 'regex', 'aaa')).toBe(false);
  });

  it('returns false for an invalid regex instead of throwing', () => {
    expect(matchBannedName('(unterminated', 'regex', 'anything')).toBe(false);
  });
});

describe('findBannedNameRuleMatch', () => {
  function rule(
    overrides: Partial<BannedNameRuleForMatch> & { id: string },
  ): BannedNameRuleForMatch {
    return {
      pattern: 'x',
      match_type: 'exact',
      action: 'kick',
      reason: null,
      ...overrides,
    };
  }

  it('returns null when no rule matches', () => {
    const rules = [rule({ id: '1', pattern: 'nope' })];
    expect(findBannedNameRuleMatch(rules, 'SomePlayer')).toBeNull();
  });

  it('prefers exact over substring over regex tiers', () => {
    const rules = [
      rule({ id: 'regex-rule', pattern: 'Bad', match_type: 'regex' }),
      rule({ id: 'substring-rule', pattern: 'Bad', match_type: 'substring' }),
      rule({ id: 'exact-rule', pattern: 'BadPlayer', match_type: 'exact' }),
    ];
    expect(findBannedNameRuleMatch(rules, 'BadPlayer')?.id).toBe('exact-rule');
  });

  it('falls back to substring when no exact rule matches, then regex', () => {
    const rules = [
      rule({ id: 'regex-rule', pattern: 'Bad\\d+', match_type: 'regex' }),
      rule({ id: 'substring-rule', pattern: 'Bad', match_type: 'substring' }),
    ];
    expect(findBannedNameRuleMatch(rules, 'xBadx')?.id).toBe('substring-rule');
    expect(findBannedNameRuleMatch(rules.slice(0, 1), 'Bad42')?.id).toBe('regex-rule');
  });

  it('within a tier, the first rule in input order wins (created_at, id order from the caller)', () => {
    const rules = [
      rule({ id: 'first', pattern: 'admin', match_type: 'substring' }),
      rule({ id: 'second', pattern: 'admin', match_type: 'substring' }),
    ];
    expect(findBannedNameRuleMatch(rules, 'the-admin-guy')?.id).toBe('first');
  });

  it('is case-insensitive across all three match types', () => {
    expect(
      findBannedNameRuleMatch(
        [rule({ id: '1', pattern: 'Cheater', match_type: 'exact' })],
        'cheater',
      )?.id,
    ).toBe('1');
    expect(
      findBannedNameRuleMatch(
        [rule({ id: '1', pattern: 'Hack', match_type: 'substring' })],
        'proHACKer',
      )?.id,
    ).toBe('1');
    expect(
      findBannedNameRuleMatch(
        [rule({ id: '1', pattern: '^admin', match_type: 'regex' })],
        'ADMIN_Bob',
      )?.id,
    ).toBe('1');
  });

  it('skips an invalid regex rule without throwing, falling through to the next rule', () => {
    const rules = [
      rule({ id: 'broken', pattern: '(unterminated', match_type: 'regex' }),
      rule({ id: 'fallback', pattern: 'anything', match_type: 'substring' }),
    ];
    expect(() => findBannedNameRuleMatch(rules, 'anything goes')).not.toThrow();
    expect(findBannedNameRuleMatch(rules, 'anything goes')?.id).toBe('fallback');
  });

  it('skips rules with an invalid match type', () => {
    const rules = [
      rule({ id: 'invalid', pattern: 'anything', match_type: 'invalid' as never }),
      rule({ id: 'fallback', pattern: 'anything', match_type: 'substring' }),
    ];
    expect(findBannedNameRuleMatch(rules, 'anything goes')?.id).toBe('fallback');
  });
});

describe('matchBannedName regex compilation cache (#1159)', () => {
  it('compiles each regex pattern once across repeated matches', () => {
    const OriginalRegExp = globalThis.RegExp;
    let compilations = 0;
    globalThis.RegExp = new Proxy(OriginalRegExp, {
      construct(target, args, newTarget) {
        if (args[0] === 'cache-probe-\\d+') compilations += 1;
        return Reflect.construct(target, args, newTarget);
      },
    });
    try {
      for (let i = 0; i < 5; i++) {
        expect(matchBannedName('cache-probe-\\d+', 'regex', 'CACHE-PROBE-42')).toBe(true);
      }
    } finally {
      globalThis.RegExp = OriginalRegExp;
    }
    expect(compilations).toBe(1);
  });

  it('drops the whole cache once 512 patterns are stored, so the next lookup recompiles', () => {
    const OriginalRegExp = globalThis.RegExp;
    let compilations = 0;
    globalThis.RegExp = new Proxy(OriginalRegExp, {
      construct(target, args, newTarget) {
        if (String(args[0]).startsWith('evict-probe-')) compilations += 1;
        return Reflect.construct(target, args, newTarget);
      },
    });
    try {
      for (let i = 0; i < 513; i++) {
        expect(matchBannedName(`evict-probe-${i}`, 'regex', `EVICT-PROBE-${i}`)).toBe(true);
      }
      expect(compilations).toBe(513);
      // Pattern 0 was evicted by the clear on the 513th insert.
      expect(matchBannedName('evict-probe-0', 'regex', 'EVICT-PROBE-0')).toBe(true);
      expect(compilations).toBe(514);
      // The latest pattern survived the clear and stays cached.
      expect(matchBannedName('evict-probe-512', 'regex', 'EVICT-PROBE-512')).toBe(true);
      expect(compilations).toBe(514);
    } finally {
      globalThis.RegExp = OriginalRegExp;
    }
  });
});
