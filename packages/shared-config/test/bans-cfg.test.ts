import { fc, test } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import { banLineExpiryDate, formatBanLine, parseBanLine } from '../src/bans-cfg.js';

const STEAM = '76561198000000001';
const EOS = '0123456789abcdef0123456789abcdef';

describe('parseBanLine', () => {
  it.each([
    [
      'prefixed Steam line',
      `[Mod] Banned:${STEAM}:1791136110 //spam`,
      'steam',
      STEAM,
      1791136110,
      'Mod',
      'spam',
    ],
    ['N/A permanent Steam line', `N/A Banned:${STEAM}:0 //perm`, 'steam', STEAM, 0, null, 'perm'],
    ['N/A EOS line', `N/A Banned:${EOS}:1791136110 //test`, 'eos', EOS, 1791136110, null, 'test'],
    [
      'name-prefixed EOS line',
      `SomePlayer Banned:${EOS}:0 //cheat`,
      'eos',
      EOS,
      0,
      'SomePlayer',
      'cheat',
    ],
    [
      'EOS without prefix or comment',
      `Banned:${EOS}:1791136110`,
      'eos',
      EOS,
      1791136110,
      null,
      null,
    ],
    [
      'upper-case EOS',
      `Admin Banned:${EOS.toUpperCase()}:0 //upper`,
      'eos',
      EOS,
      0,
      'Admin',
      'upper',
    ],
    [
      'bare Steam form',
      `${STEAM}:1791136110 //bare steam`,
      'steam',
      STEAM,
      1791136110,
      null,
      'bare steam',
    ],
    ['bare EOS form', `${EOS}:1791136110 //bare eos`, 'eos', EOS, 1791136110, null, 'bare eos'],
    ['trailing carriage return', `Banned:${STEAM}:0 //x\r`, 'steam', STEAM, 0, null, 'x'],
  ])('parses %s', (_label, line, idKind, id, expiryUnix, adminName, comment) => {
    expect(parseBanLine(line)).toMatchObject({ idKind, id, expiryUnix, adminName, comment });
  });

  it.each([
    ['blank line', ''],
    ['whitespace only', '   '],
    ['// comment', '// comment only'],
    ['commented-out ban', `// Banned:${STEAM}:0`],
    ['# comment', '# hash'],
    ['non-numeric expiry', `Banned:${STEAM}:abc //bad`],
    ['short id', 'Banned:12345:0'],
    ['id glued to a longer digit run', `Banned:${STEAM}9:0`],
    ['id glued to a leading letter run', `Banned:x${STEAM}:0`],
    ['expiry beyond safe integers', `Banned:${STEAM}:99999999999999999999`],
    ['an id-shaped token only inside the comment', `Banned:junk // ${STEAM}:5`],
    ['an id-shaped token in the comment of a bare junk line', `junk //${EOS}:5`],
  ])('returns null for %s', (_label, line) => {
    expect(parseBanLine(line)).toBeNull();
  });

  it('reads the id before the comment, never one named inside it', () => {
    const other = '76561198000000009';

    expect(parseBanLine(`Banned:${STEAM}:0 // alt of ${other}:5`)).toMatchObject({
      id: STEAM,
      expiryUnix: 0,
      comment: `alt of ${other}:5`,
    });
    expect(parseBanLine(`${EOS}:7 //${other}:5`)).toMatchObject({
      id: EOS,
      expiryUnix: 7,
      comment: `${other}:5`,
    });
  });

  it('keeps the raw prefix for bracketed text', () => {
    expect(parseBanLine(`[Mod] Banned:${STEAM}:0`)?.prefix).toBe('[Mod]');
  });
});

describe('formatBanLine', () => {
  it('writes the reason as a trailer and collapses line breaks', () => {
    expect(formatBanLine({ id: STEAM, expiryUnix: 5, reason: 'a\r\nb' })).toBe(
      `Banned:${STEAM}:5 // a b`,
    );
  });

  it('omits the trailer without a reason', () => {
    expect(formatBanLine({ id: EOS, expiryUnix: 0 })).toBe(`Banned:${EOS}:0`);
    expect(formatBanLine({ id: EOS, expiryUnix: 0, reason: '  ' })).toBe(`Banned:${EOS}:0`);
  });

  test.prop([
    fc.oneof(fc.stringMatching(/^[0-9]{17}$/), fc.stringMatching(/^[0-9a-f]{32}$/)),
    fc.integer({ min: 0, max: 4_000_000_000 }),
    fc.option(fc.stringMatching(/^[A-Za-z0-9 ,.!-]{1,40}$/), { nil: null }),
  ])('parseBanLine reads back what formatBanLine wrote', (id, expiryUnix, reason) => {
    const parsed = parseBanLine(formatBanLine({ id, expiryUnix, reason }));

    expect(parsed?.id).toBe(id);
    expect(parsed?.expiryUnix).toBe(expiryUnix);
    expect(parsed?.comment).toBe(reason?.trim() || null);
  });

  test.prop([
    fc.constantFrom('', 'N/A ', 'Admin ', '[Mod] ', '(Mod One) '),
    fc.constantFrom('', 'Banned:'),
    fc.oneof(fc.stringMatching(/^[0-9]{17}$/), fc.stringMatching(/^[0-9a-fA-F]{32}$/)),
    fc.integer({ min: 0, max: 4_000_000_000 }),
  ])(
    'reads the id and expiry whatever prefix and id case the line has',
    (prefix, banned, id, expiry) => {
      const parsed = parseBanLine(`${prefix}${banned}${id}:${expiry}`);

      expect(parsed?.id).toBe(id.toLowerCase());
      expect(parsed?.expiryUnix).toBe(expiry);
      expect(parsed?.idKind).toBe(id.length === 17 ? 'steam' : 'eos');
      expect(parsed?.adminName === null).toBe(prefix === '' || prefix === 'N/A ');
    },
  );

  test.prop([fc.string({ maxLength: 120 })])(
    'never throws and only ever returns a normalised id',
    (line) => {
      const parsed = parseBanLine(line);

      if (parsed === null) return;
      expect(parsed.id).toMatch(/^(?:[0-9]{17}|[0-9a-f]{32})$/);
      expect(Number.isSafeInteger(parsed.expiryUnix)).toBe(true);
    },
  );
});

describe('banLineExpiryDate', () => {
  it('turns a unix expiry into a date', () => {
    expect(banLineExpiryDate(1_800_000_000)?.toISOString()).toBe('2027-01-15T08:00:00.000Z');
  });

  it('reads 0 as permanent', () => {
    expect(banLineExpiryDate(0)).toBeNull();
  });

  it('reads an expiry past the year 9999 as permanent, up to the largest safe integer', () => {
    expect(banLineExpiryDate(253_402_300_799)?.toISOString()).toBe('9999-12-31T23:59:59.000Z');
    expect(banLineExpiryDate(253_402_300_800)).toBeNull();
    expect(banLineExpiryDate(Number.MAX_SAFE_INTEGER)).toBeNull();
  });

  it('never yields an invalid date for anything parseBanLine accepts', () => {
    const parsed = parseBanLine('Banned:76561198000000001:9007199254740991');
    expect(parsed).not.toBeNull();
    expect(banLineExpiryDate(parsed?.expiryUnix ?? 0)).toBeNull();
  });
});
