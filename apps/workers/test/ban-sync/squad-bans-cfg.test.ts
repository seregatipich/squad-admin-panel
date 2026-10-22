import { formatBanLine } from '@squad/shared-config';
import { describe, expect, it } from 'vitest';
import { parseBanList } from '../../src/ban-sync/adapters/index.js';
import { parseSquadBansCfg } from '../../src/ban-sync/adapters/squad-bans-cfg.js';

describe('parseSquadBansCfg', () => {
  it('parses a permanent ban (expiry 0) with expiresAt null', () => {
    const { records, skipped } = parseSquadBansCfg('Banned:76561198000000001:0');
    expect(skipped).toBe(0);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      steamId64: '76561198000000001',
      expiresAt: null,
      adminName: null,
      reason: null,
    });
  });

  it('parses a temporary ban with a correct expiry Date', () => {
    const { records } = parseSquadBansCfg('Banned:76561198000000002:1893456000');
    expect(records).toHaveLength(1);
    expect(records[0]?.expiresAt).toEqual(new Date(1893456000 * 1000));
  });

  it('extracts admin_name from a bracketed prefix and reason from a trailing comment', () => {
    const { records } = parseSquadBansCfg('[AdminX] Banned:76561198000000003:0 //cheating');
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      steamId64: '76561198000000003',
      adminName: 'AdminX',
      reason: 'cheating',
      expiresAt: null,
    });
  });

  it('keeps a ban whose admin name holds a `//`, with the admin and the reason', () => {
    const { records, skipped } = parseSquadBansCfg(
      'Tim//Admin Banned:76561198000000004:0 //cheating',
    );
    expect(skipped).toBe(0);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      steamId64: '76561198000000004',
      adminName: 'Tim//Admin',
      reason: 'cheating',
    });
  });

  it('skips a malformed line and a non-17-digit SteamID64, counting them', () => {
    const text = ['not a ban line at all', 'Banned:12345:0', 'Banned:76561198000000004:0'].join(
      '\n',
    );
    const { records, skipped } = parseSquadBansCfg(text);
    expect(records).toHaveLength(1);
    expect(records[0]?.steamId64).toBe('76561198000000004');
    expect(skipped).toBe(2);
  });

  it('ignores blank lines and comment-only lines', () => {
    const text = [
      '',
      '   ',
      '// just a comment',
      'Banned:76561198000000005:0',
      '#hash comment',
    ].join('\n');
    const { records, skipped } = parseSquadBansCfg(text);
    expect(records).toHaveLength(1);
    expect(skipped).toBe(0);
  });
});

describe('parseSquadBansCfg expiry past the year 9999', () => {
  it.each([253_402_300_800, 8_640_000_000_000, 99_999_999_999_999])(
    'reads expiry %i as a permanent ban instead of skipping the line',
    (expiryUnix) => {
      const result = parseSquadBansCfg(`Banned:76561198000000010:${expiryUnix}`);
      expect(result.skipped).toBe(0);
      expect(result.records).toHaveLength(1);
      expect(result.records[0]?.expiresAt).toBeNull();
    },
  );

  it('keeps the last second of the year 9999 as a date', () => {
    const result = parseSquadBansCfg('Banned:76561198000000010:253402300799');
    expect(result.records[0]?.expiresAt?.toISOString()).toBe('9999-12-31T23:59:59.000Z');
  });
});

describe('parseSquadBansCfg with EOS ids and the bare form', () => {
  const steam = '76561198000000001';
  const eos = '0123456789abcdef0123456789abcdef';
  const table = [
    `Banned:${steam}:1791136110 //cheat`,
    `[Admin] Banned:${steam}:0 //perm`,
    `N/A Banned:${eos}:1791136110 //eos temp`,
    `N/A Banned:${eos}:0`,
    `Admin Banned:${eos.toUpperCase()}:0 //upper`,
    `${steam}:1791136110 //bare steam`,
    `${eos}:1791136110 //bare eos`,
    '// comment only',
    '# hash',
    `Banned:${steam}:abc //bad`,
  ];

  it.each([
    ['LF', '\n'],
    ['CRLF', '\r\n'],
  ])('imports every ban line of a mixed list (%s)', (_label, eol) => {
    const { records, skipped } = parseSquadBansCfg(table.join(eol));

    expect(records).toHaveLength(7);
    expect(skipped).toBe(1);
    expect(records.filter((r) => r.eosId !== null).map((r) => r.eosId)).toEqual([
      eos,
      eos,
      eos,
      eos,
    ]);
    expect(records.filter((r) => r.steamId64 !== null)).toHaveLength(3);
  });

  it('keeps one identifier per record and maps N/A to no admin', () => {
    const { records } = parseSquadBansCfg(`N/A Banned:${eos}:1791136110 //eos temp\r\n`);

    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      eosId: eos,
      steamId64: null,
      adminName: null,
      reason: 'eos temp',
      expiresAt: new Date(1791136110 * 1000),
    });
  });

  it('does not make an all-EOS list a failed sync', () => {
    const result = parseBanList('squad_bans_cfg', `N/A Banned:${eos}:0 //perm\n`);

    expect(result.records).toHaveLength(1);
    expect(result.skipped).toBe(0);
  });

  it('round-trips the lines the public ban list publishes', () => {
    const published = [
      formatBanLine({ id: steam, expiryUnix: 0, reason: 'steam only' }),
      formatBanLine({ id: eos, expiryUnix: 1791136110, reason: 'eos only' }),
    ].join('\n');

    const { records, skipped } = parseSquadBansCfg(published);

    expect(skipped).toBe(0);
    expect(records.map((r) => [r.steamId64, r.eosId, r.reason])).toEqual([
      [steam, null, 'steam only'],
      [null, eos, 'eos only'],
    ]);
  });
});
