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

  it.each([
    [
      'a `//` inside the admin name',
      `Tim//Admin [SteamID 76561198000000009] Banned:${STEAM}:0 //cheat`,
      'Tim//Admin [SteamID 76561198000000009]',
      'cheat',
    ],
    [
      'a URL clan tag in the admin name',
      `[https://clan.example] Banned:${EOS}:1791136110 //spam`,
      '[https://clan.example]',
      'spam',
    ],
    ['a `//` prefix and no reason', `Tim//Admin Banned:${STEAM}:5`, 'Tim//Admin', null],
  ])('reads the ban of a line with %s before the ban token', (_label, line, prefix, comment) => {
    expect(parseBanLine(line)).toMatchObject({ prefix, comment, expiryUnix: expect.any(Number) });
    expect(parseBanLine(line)?.id).toBe(line.includes(STEAM) ? STEAM : EOS);
  });

  it('still reads only the first ban token when the reason names another one', () => {
    const other = '76561198000000009';

    expect(parseBanLine(`Tim//Admin Banned:${STEAM}:0 //alt Banned:${other}:5`)).toMatchObject({
      id: STEAM,
      expiryUnix: 0,
      comment: `alt Banned:${other}:5`,
    });
  });

  it.each([
    [
      'an invalid first ban token followed by a ban-shaped reason',
      `Banned:junk // Banned:${STEAM}:5`,
    ],
    ['an unparsable tail after the expiry', `Tim//Admin Banned:${STEAM}:5 trailing`],
    ['a short id after the token', 'Tim//Admin Banned:12345:0'],
  ])('returns null for %s', (_label, line) => {
    expect(parseBanLine(line)).toBeNull();
  });

  it('keeps a bare line whose reason mentions the ban token', () => {
    expect(parseBanLine(`${STEAM}:5 //was Banned:foo`)).toMatchObject({ id: STEAM, expiryUnix: 5 });
    expect(parseBanLine(`${STEAM}:5 //was Banned:${EOS}:7`)).toMatchObject({
      id: STEAM,
      expiryUnix: 5,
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

  test.prop([
    fc.constantFrom('Tim//Admin ', '[https://clan.example] ', 'a//b//c ', 'x// '),
    fc.oneof(fc.stringMatching(/^[0-9]{17}$/), fc.stringMatching(/^[0-9a-fA-F]{32}$/)),
    fc.integer({ min: 0, max: 4_000_000_000 }),
    fc.option(fc.constantFrom('cheat', 'alt of 76561198000000009:5', 'Banned:junk'), { nil: null }),
  ])(
    'reads the ban token behind a `//` in the admin name, and the reason after the expiry',
    (prefix, id, expiry, reason) => {
      const parsed = parseBanLine(
        `${prefix}Banned:${id}:${expiry}${reason === null ? '' : ` //${reason}`}`,
      );

      expect(parsed?.id).toBe(id.toLowerCase());
      expect(parsed?.expiryUnix).toBe(expiry);
      expect(parsed?.prefix).toBe(prefix.trim());
      expect(parsed?.comment).toBe(reason);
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
