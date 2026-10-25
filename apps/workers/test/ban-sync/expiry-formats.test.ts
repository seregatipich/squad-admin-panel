import { afterEach, describe, expect, it } from 'vitest';
import { parseBattlemetrics } from '../../src/ban-sync/adapters/battlemetrics-json.js';
import { parseCsv } from '../../src/ban-sync/adapters/csv.js';
import { parseJsonGeneric, readExpiry } from '../../src/ban-sync/adapters/json-generic.js';

/**
 * The formats a JSON, BattleMetrics or CSV `expires_at` may use (#248): ISO 8601, RFC 2822
 * and unix seconds from 100000000, as a JSON number or, because every CSV cell is text,
 * as a digits-only CSV cell. A digits-only JSON string is rejected (#242). Everything else
 * is a rejected record, and every accepted value reads the same under any host time zone.
 */

const STEAM = '76561198000000010';
const GOOD_STEAM = '76561198000000011';

const accepted: Array<[input: string | number, iso: string]> = [
  ['2030-06-05', '2030-06-05T00:00:00.000Z'],
  ['2030-06-05 12:00:00', '2030-06-05T12:00:00.000Z'],
  ['2030-06-05T12:00', '2030-06-05T12:00:00.000Z'],
  ['2030-06-05T12:00:00Z', '2030-06-05T12:00:00.000Z'],
  ['2030-06-05T12:00:00.1Z', '2030-06-05T12:00:00.100Z'],
  ['2030-06-05T12:00:00.12Z', '2030-06-05T12:00:00.120Z'],
  ['2030-06-05T12:00:00.123Z', '2030-06-05T12:00:00.123Z'],
  ['2030-06-05T12:00:00.123456789Z', '2030-06-05T12:00:00.123Z'],
  ['2030-06-05T12:00:00+03:00', '2030-06-05T09:00:00.000Z'],
  ['2030-06-05T12:00:00+0300', '2030-06-05T09:00:00.000Z'],
  ['2030-06-05T12:00:00-0530', '2030-06-05T17:30:00.000Z'],
  ['2030-06-05T12:00:00-23:59', '2030-06-06T11:59:00.000Z'],
  ['2028-02-29', '2028-02-29T00:00:00.000Z'],
  ['Wed, 05 Jun 2030 12:00:00 GMT', '2030-06-05T12:00:00.000Z'],
  ['Wed, 05 Jun 2030 12:00:00', '2030-06-05T12:00:00.000Z'],
  ['Wed, 05 Jun 2030 12:00:00 +0300', '2030-06-05T09:00:00.000Z'],
  ['Wed, 05 Jun 2030 12:00:00 -0530', '2030-06-05T17:30:00.000Z'],
  ['wed, 5 jun 2030 12:00 ut', '2030-06-05T12:00:00.000Z'],
  ['5 JUN 2030 12:00:00 Z', '2030-06-05T12:00:00.000Z'],
  [1_893_456_000, '2030-01-01T00:00:00.000Z'],
  [100_000_000, '1973-03-03T09:46:40.000Z'],
  [253_402_300_799, '9999-12-31T23:59:59.000Z'],
  ['0001-01-01T00:00:00Z', '0001-01-01T00:00:00.000Z'],
];

const rejected: Array<string | number> = [
  'Permanent 1',
  'never 5',
  'tbd 1',
  'Permanent - 2030',
  '1 2',
  '12',
  'N/A 2031',
  'tomorrow',
  '05.06.2030',
  '31.12.2026',
  '6/5/2030',
  '2030/06/05',
  'Jun 5 2030',
  'June 5, 2030',
  '2030',
  '2030-06',
  '20301231',
  '2030-02-30',
  '2030-02-31T00:00:00Z',
  '2029-02-29',
  '2030-13-01',
  '2030-00-10',
  '2030-06-00',
  '2030-06-05 25:00:00',
  '2030-06-05T12:60:00Z',
  '2030-06-05T24:00:00Z',
  '2030-06-05T12:00:60Z',
  '2030-06-05T12:00:00+25:00',
  '2030-06-05T12:00:00+23:60',
  '2030-06-05+03:00',
  '2030-06-05t12:00:00z',
  'Wed, 31 Jun 2030 12:00:00 GMT',
  'Wed, 05 Jun 2030 12:00:00 EST',
  'Wed, 05 Jun 2030 24:00:00 GMT',
  'Wed, 05 Foo 2030 12:00:00 GMT',
  '0000-01-01',
  '9999-12-31T23:59:59-01:00',
  '0001-01-01T00:00:00+03:00',
  '0',
  '-1',
  '12345678',
  '000000000',
  '1893456000',
  '100000000',
  '999999999',
  '1893456000.5',
  '+1893456000',
  '1893456000000',
  0,
  -1,
  5,
  99_999_999,
];

describe('readExpiry accepts only ISO 8601, RFC 2822 and unix seconds as a number', () => {
  it.each(accepted)('reads %j as %s', (input, iso) => {
    expect(readExpiry(input)).toEqual({ rejected: false, expiresAt: new Date(iso) });
  });

  it.each(rejected)('rejects %j', (input) => {
    expect(readExpiry(input)).toMatchObject({ rejected: true });
  });

  it.each([null, undefined, '', '   ', ' \t\n '])('reads %j as a permanent ban', (input) => {
    expect(readExpiry(input)).toEqual({ rejected: false, expiresAt: null });
  });

  it('reads a value with surrounding spaces as that value', () => {
    expect(readExpiry(' 2030-06-05T12:00:00Z ')).toEqual({
      rejected: false,
      expiresAt: new Date('2030-06-05T12:00:00.000Z'),
    });
  });

  it('names the sentinel in the reason for 0 and -1, which are not "never"', () => {
    expect(readExpiry(0)).toEqual({
      rejected: true,
      rejection: 'expires_at 0 is below 100000000 unix seconds; leave it empty for a permanent ban',
    });
    expect(readExpiry(-1)).toMatchObject({
      rejected: true,
      rejection: expect.stringContaining('below 100000000 unix seconds'),
    });
  });

  it('says a digits-only string is a numeric string that is not accepted, and what to write instead', () => {
    expect(readExpiry('1893456000')).toEqual({
      rejected: true,
      rejection:
        'expires_at "1893456000" is a numeric string, which is not accepted; write unix seconds as a JSON number',
    });
  });

  it('says a non-date string is not a readable date', () => {
    expect(readExpiry('Permanent 1')).toEqual({
      rejected: true,
      rejection: 'expires_at "Permanent 1" is not a readable date',
    });
  });

  it('says a date shifted outside the years 1 to 9999 by its offset is outside them', () => {
    expect(readExpiry('9999-12-31T23:59:59-01:00')).toEqual({
      rejected: true,
      rejection: 'expires_at "9999-12-31T23:59:59-01:00" is outside the years 1 to 9999',
    });
  });
});

describe('readExpiry for a CSV cell, which is always text', () => {
  const csvCell = { digitsAreUnixSeconds: true };

  it.each([
    ['1893456000', '2030-01-01T00:00:00.000Z'],
    ['100000000', '1973-03-03T09:46:40.000Z'],
    ['999999999', '2001-09-09T01:46:39.000Z'],
    ['253402300799', '9999-12-31T23:59:59.000Z'],
    [' 1893456000 ', '2030-01-01T00:00:00.000Z'],
    ['2030-06-05T12:00:00Z', '2030-06-05T12:00:00.000Z'],
  ])('reads the cell %j as %s', (cell, iso) => {
    expect(readExpiry(cell, csvCell)).toEqual({ rejected: false, expiresAt: new Date(iso) });
  });

  it.each(['0', '2030', '20301231', '99999999', '1893456000000', '253402300800', 'Permanent 1'])(
    'rejects the cell %j',
    (cell) => {
      expect(readExpiry(cell, csvCell)).toMatchObject({ rejected: true });
    },
  );

  it('keeps an empty or whitespace-only cell permanent', () => {
    expect(readExpiry('', csvCell)).toEqual({ rejected: false, expiresAt: null });
    expect(readExpiry('   ', csvCell)).toEqual({ rejected: false, expiresAt: null });
  });

  it('names the minimum for a short cell and the range for a long one', () => {
    expect(readExpiry('2030', csvCell)).toEqual({
      rejected: true,
      rejection:
        'expires_at 2030 is below 100000000 unix seconds; leave it empty for a permanent ban',
    });
    expect(readExpiry('1893456000000', csvCell)).toEqual({
      rejected: true,
      rejection: 'expires_at 1893456000000 is outside the years 1 to 9999 as unix seconds',
    });
  });

  it('does not change how a JSON string is read when the option is absent', () => {
    expect(readExpiry('1893456000', {})).toMatchObject({ rejected: true });
    expect(readExpiry('1893456000')).toMatchObject({ rejected: true });
  });
});

describe('the accepted and rejected sets do not depend on the host time zone', () => {
  const originalTz = process.env.TZ;
  afterEach(() => {
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
  });

  it.each(['UTC', 'America/New_York', 'Europe/Moscow', 'Pacific/Kiritimati'])(
    'reads every accepted value the same and rejects every rejected one under %s',
    (zone) => {
      process.env.TZ = zone;
      for (const [input, iso] of accepted) {
        expect(readExpiry(input), `${input} under ${zone}`).toEqual({
          rejected: false,
          expiresAt: new Date(iso),
        });
      }
      for (const input of rejected) {
        expect(readExpiry(input), `${input} under ${zone}`).toMatchObject({ rejected: true });
      }
    },
  );
});

describe('a rejected expires_at skips the record in every adapter', () => {
  const csvConfig = { csv: { columns: { steam_id64: 'steam', expires_at: 'exp' } } };
  const rejectionFor = (value: string) =>
    expect.stringContaining(`expires_at ${JSON.stringify(value)} is not a readable date`);

  it.each(['Permanent 1', '05.06.2030'])('json_generic: %j', (value) => {
    const result = parseJsonGeneric(
      JSON.stringify([
        { steam_id64: STEAM, expires_at: value },
        { steam_id64: GOOD_STEAM, expires_at: '2030-06-05T12:00:00Z' },
      ]),
    );
    expect(result.records.map((record) => record.steamId64)).toEqual([GOOD_STEAM]);
    expect(result.skipped).toBe(1);
    expect(result.rejected).toEqual([
      { steamId64: STEAM, eosId: null, rejection: rejectionFor(value) },
    ]);
  });

  it.each(['Permanent 1', '05.06.2030'])('battlemetrics_json: %j', (value) => {
    const record = (identifier: string, expires: string) => ({
      attributes: { identifiers: [{ type: 'steamID', identifier }], expires },
    });
    const result = parseBattlemetrics(
      JSON.stringify({
        data: [record(STEAM, value), record(GOOD_STEAM, '2030-06-05T12:00:00Z')],
      }),
    );
    expect(result.records.map((entry) => entry.steamId64)).toEqual([GOOD_STEAM]);
    expect(result.skipped).toBe(1);
    expect(result.rejected).toEqual([
      { steamId64: STEAM, eosId: null, rejection: rejectionFor(value) },
    ]);
  });

  it('csv: Permanent 1 and a bare 0 are rejected, a date cell is kept', () => {
    const result = parseCsv(
      `steam,exp\n${STEAM},Permanent 1\n76561198000000012,0\n${GOOD_STEAM},2030-06-05T12:00:00Z`,
      csvConfig,
    );
    expect(result.records.map((record) => record.steamId64)).toEqual([GOOD_STEAM]);
    expect(result.skipped).toBe(2);
    expect(result.rejected.map((entry) => entry.steamId64)).toEqual([STEAM, '76561198000000012']);
  });

  it.each(['1893456000', '100000000'])(
    'json_generic and battlemetrics_json: the string %j',
    (value) => {
      const record = (identifier: string, expires: string | number) => ({
        attributes: { identifiers: [{ type: 'steamID', identifier }], expires },
      });
      const json = parseJsonGeneric(
        JSON.stringify([
          { steam_id64: STEAM, expires_at: value },
          { steam_id64: GOOD_STEAM, expires_at: Number(value) },
        ]),
      );
      const battlemetrics = parseBattlemetrics(
        JSON.stringify({ data: [record(STEAM, value), record(GOOD_STEAM, Number(value))] }),
      );

      for (const result of [json, battlemetrics]) {
        expect(result.records.map((entry) => entry.steamId64)).toEqual([GOOD_STEAM]);
        expect(result.records[0]?.expiresAt).toEqual(new Date(Number(value) * 1000));
        expect(result.skipped).toBe(1);
        expect(result.rejected).toEqual([
          {
            steamId64: STEAM,
            eosId: null,
            rejection: `expires_at "${value}" is a numeric string, which is not accepted; write unix seconds as a JSON number`,
          },
        ]);
      }
    },
  );

  it('csv: a digits cell is unix seconds from 9 digits, anything shorter is rejected', () => {
    const result = parseCsv(
      `steam,exp\n${STEAM},2030\n76561198000000012,1893456000\n76561198000000013,12345678`,
      csvConfig,
    );
    expect(result.records.map((record) => record.expiresAt)).toEqual([
      new Date('2030-01-01T00:00:00.000Z'),
    ]);
    expect(result.rejected.map((entry) => entry.steamId64)).toEqual([STEAM, '76561198000000013']);
  });
});
