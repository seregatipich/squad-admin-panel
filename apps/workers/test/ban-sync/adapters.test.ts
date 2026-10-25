import { afterEach, describe, expect, it } from 'vitest';
import { parseBattlemetrics } from '../../src/ban-sync/adapters/battlemetrics-json.js';
import { parseCsv } from '../../src/ban-sync/adapters/csv.js';
import { parseBanList } from '../../src/ban-sync/adapters/index.js';
import {
  parseJsonGeneric,
  readExpiry,
  unixSecondsToDate,
} from '../../src/ban-sync/adapters/json-generic.js';

describe('parseBattlemetrics', () => {
  const fixture = JSON.stringify({
    data: [
      {
        attributes: {
          identifiers: [{ type: 'steamID', identifier: '76561198000000010' }],
          reason: 'teamkilling',
          note: 'AdminY',
          timestamp: '2026-01-01T00:00:00.000Z',
          expires: null,
        },
      },
      {
        attributes: {
          identifiers: [{ type: 'steamID', identifier: '76561198000000011' }],
          reason: 'aimbot',
          note: 'AdminZ',
          timestamp: '2026-01-02T00:00:00.000Z',
          expires: '2026-02-01T00:00:00.000Z',
        },
      },
      {
        attributes: {
          identifiers: [{ type: 'ip', identifier: '1.2.3.4' }],
          reason: 'no steam id',
        },
      },
    ],
  });

  it('maps the default BattleMetrics shape, with null expires meaning permanent', () => {
    const { records, skipped } = parseBattlemetrics(fixture);
    expect(records).toHaveLength(2);
    expect(skipped).toBe(1);
    expect(records[0]).toMatchObject({
      steamId64: '76561198000000010',
      reason: 'teamkilling',
      adminName: 'AdminY',
      expiresAt: null,
    });
    expect(records[1]?.expiresAt).toEqual(new Date('2026-02-01T00:00:00.000Z'));
  });

  it('supports overriding the field mapping via parser_config', () => {
    const custom = JSON.stringify({
      results: [
        { attributes: { identifiers: [{ type: 'steamID', identifier: '76561198000000012' }] } },
      ],
    });
    const { records } = parseBattlemetrics(custom, { list_path: 'results' });
    expect(records).toHaveLength(1);
    expect(records[0]?.steamId64).toBe('76561198000000012');
  });
});

describe('parseJsonGeneric', () => {
  it('maps records via dot-path parser_config fields, honoring list_path', () => {
    const fixture = JSON.stringify({
      bans: [
        { player: { steam: '76561198000000020' }, meta: { why: 'cheating' } },
        { player: {}, meta: { why: 'no id' } },
      ],
    });
    const { records, skipped } = parseJsonGeneric(fixture, {
      list_path: 'bans',
      fields: { steam_id64: 'player.steam', reason: 'meta.why' },
    });
    expect(records).toHaveLength(1);
    expect(skipped).toBe(1);
    expect(records[0]).toMatchObject({ steamId64: '76561198000000020', reason: 'cheating' });
  });

  it('skips records with neither steam_id64 nor eos_id', () => {
    const fixture = JSON.stringify([{ nickname: 'Ghost' }]);
    const { records, skipped } = parseJsonGeneric(fixture, {});
    expect(records).toHaveLength(0);
    expect(skipped).toBe(1);
  });
});

describe('parseCsv', () => {
  it('parses header-named columns', () => {
    const csv = [
      'steam_id64,reason',
      '76561198000000030,aimbot',
      '76561198000000031,teamkill',
    ].join('\n');
    const { records, skipped } = parseCsv(csv, {
      csv: { has_header: true, columns: { steam_id64: 'steam_id64', reason: 'reason' } },
    });
    expect(skipped).toBe(0);
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({ steamId64: '76561198000000030', reason: 'aimbot' });
  });

  it('parses indexed columns without a header, honoring quoted fields', () => {
    const csv = ['76561198000000032,"aim, bot"'].join('\n');
    const { records } = parseCsv(csv, {
      csv: { has_header: false, columns: { steam_id64: 0, reason: 1 } },
    });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ steamId64: '76561198000000032', reason: 'aim, bot' });
  });

  it('skips a row lacking any identity column', () => {
    const csv = ['steam_id64,reason', ',no id here'].join('\n');
    const { records, skipped } = parseCsv(csv, {
      csv: { has_header: true, columns: { steam_id64: 'steam_id64', reason: 'reason' } },
    });
    expect(records).toHaveLength(0);
    expect(skipped).toBe(1);
  });
});

describe('parseBanList', () => {
  it('throws for an unknown format', () => {
    expect(() => parseBanList('unknown_format', '')).toThrow(/unsupported/);
  });

  it('dispatches to the matching adapter', () => {
    const { records } = parseBanList('squad_bans_cfg', 'Banned:76561198000000040:0');
    expect(records).toHaveLength(1);
  });
});

describe('adapter hardening', () => {
  it('reads the BattleMetrics nickname from the name identifier by default', () => {
    const text = JSON.stringify({
      data: [
        {
          attributes: {
            identifiers: [
              { type: 'steamID', identifier: '76561198000000010' },
              { type: 'name', identifier: 'Griefer' },
            ],
          },
        },
      ],
    });
    expect(parseBattlemetrics(text).records[0]?.nickname).toBe('Griefer');
  });

  it('reads an issued_at outside the Date range as null instead of emitting Invalid Date', () => {
    const bm = JSON.stringify({
      data: [
        {
          attributes: {
            identifiers: [{ type: 'steamID', identifier: '76561198000000010' }],
            timestamp: 1e300,
          },
        },
      ],
    });
    expect(parseBattlemetrics(bm).records[0]?.issuedAt).toBeNull();
    const json = JSON.stringify([{ steam_id64: '76561198000000010', issued_at: -62_135_596_801 }]);
    expect(parseJsonGeneric(json).records[0]?.issuedAt).toBeNull();
  });

  it('keeps the first and last second Postgres can store as dates', () => {
    const json = JSON.stringify([
      { steam_id64: '76561198000000010', issued_at: -62_135_596_800, expires_at: 253_402_300_799 },
    ]);
    const [record] = parseJsonGeneric(json).records;
    expect(record?.issuedAt?.toISOString()).toBe('0001-01-01T00:00:00.000Z');
    expect(record?.expiresAt?.toISOString()).toBe('9999-12-31T23:59:59.000Z');
  });

  it('rejects malformed parser_config with a descriptive error', () => {
    expect(() => parseJsonGeneric('[]', { list_path: 5 })).toThrow(/list_path must be a string/);
    expect(() => parseBattlemetrics('{}', { fields: { reason: 7 } })).toThrow(
      /fields\.reason must be a string/,
    );
    expect(() => parseJsonGeneric('[]', { fields: 'reason' })).toThrow(/fields must be an object/);
    expect(() => parseCsv('a', { csv: { delimiter: '||' } })).toThrow(/single character/);
    expect(() => parseCsv('a', { csv: { has_header: 'yes' } })).toThrow(/has_header/);
  });

  it('fails when list_path does not resolve to an array instead of reading no bans', () => {
    const body = JSON.stringify({ bans: [{ steam_id64: '76561198000000010' }] });
    expect(() => parseJsonGeneric(body, { list_path: 'items' })).toThrow(
      /json_generic: parser_config\.list_path "items" is not an array/,
    );
    expect(() => parseJsonGeneric(JSON.stringify({ error: 'maintenance' }))).toThrow(
      /the JSON root is not an array/,
    );
    expect(() => parseBattlemetrics(JSON.stringify({ errors: [] }))).toThrow(
      /battlemetrics_json: parser_config\.list_path "data" is not an array/,
    );
    expect(parseJsonGeneric('[]').records).toEqual([]);
  });
});

describe('parseBanList refuses a body with rows but no bans', () => {
  it('throws when every CSV row is skipped after a header rename', () => {
    const csv = ['steamid,reason', '76561198000000030,aimbot'].join('\n');
    expect(() =>
      parseBanList('csv', csv, { csv: { columns: { steam_id64: 'steam_id64' } } }),
    ).toThrow(/csv: none of the 1 rows parsed into a ban/);
  });

  it('throws for an HTML page served instead of a Bans.cfg', () => {
    expect(() => parseBanList('squad_bans_cfg', '<html>\n<body>502</body>\n</html>')).toThrow(
      /squad_bans_cfg: none of the 3 rows parsed/,
    );
  });

  it('accepts an empty body or a list with some skipped rows', () => {
    expect(parseBanList('squad_bans_cfg', '')).toEqual({ records: [], skipped: 0, rejected: [] });
    const mixed = parseBanList('squad_bans_cfg', 'Banned:76561198000000040:0\ngarbage');
    expect(mixed).toMatchObject({ skipped: 1, records: [{ steamId64: '76561198000000040' }] });
  });
});

describe('timestamps without an offset', () => {
  const originalTz = process.env.TZ;
  afterEach(() => {
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
  });

  it('reads offset-less ISO date-times as UTC whatever the host time zone', () => {
    process.env.TZ = 'Asia/Vladivostok';
    const expected = new Date('2026-03-04T05:06:07.000Z');

    const json = JSON.stringify([
      { steam_id64: '76561198000000010', expires_at: '2026-03-04T05:06:07' },
      { steam_id64: '76561198000000011', expires_at: '2026-03-04 05:06:07' },
      { steam_id64: '76561198000000012', expires_at: '2026-03-04T05:06:07+00:00' },
    ]);
    expect(parseJsonGeneric(json).records.map((record) => record.expiresAt)).toEqual([
      expected,
      expected,
      expected,
    ]);

    const csv = 'steam,exp\n76561198000000010,2026-03-04 05:06:07';
    const parsed = parseCsv(csv, { csv: { columns: { steam_id64: 'steam', expires_at: 'exp' } } });
    expect(parsed.records[0]?.expiresAt).toEqual(expected);
  });

  it('keeps an explicit offset', () => {
    process.env.TZ = 'Asia/Vladivostok';
    const json = JSON.stringify([
      { steam_id64: '76561198000000010', expires_at: '2026-03-04T05:06:07+03:00' },
    ]);
    expect(parseJsonGeneric(json).records[0]?.expiresAt).toEqual(
      new Date('2026-03-04T02:06:07.000Z'),
    );
  });
});

describe('a numeric expires_at that is not a storable unix-seconds date', () => {
  const STEAM = '76561198000000010';
  const GOOD_STEAM = '76561198000000011';
  const csvConfig = {
    csv: { columns: { steam_id64: 'steam', issued_at: 'issued', expires_at: 'exp' } },
  };

  /** The same two bans in each format: one whose expiry is `rawExpiry`, one with a valid expiry. */
  const formats: Array<[string, (rawExpiry: string) => string, Record<string, unknown>]> = [
    [
      'json_generic',
      (rawExpiry) =>
        `[{"steam_id64":"${STEAM}","expires_at":${rawExpiry}},{"steam_id64":"${GOOD_STEAM}","expires_at":1893456000}]`,
      {},
    ],
    [
      'battlemetrics_json',
      (rawExpiry) =>
        `{"data":[{"attributes":{"identifiers":[{"type":"steamID","identifier":"${STEAM}"}],"expires":${rawExpiry}}},` +
        `{"attributes":{"identifiers":[{"type":"steamID","identifier":"${GOOD_STEAM}"}],"expires":1893456000}}]}`,
      {},
    ],
    [
      'csv',
      (rawExpiry) => `steam,issued,exp\n${STEAM},,${rawExpiry}\n${GOOD_STEAM},,1893456000`,
      csvConfig,
    ],
  ];

  const unstorable = [
    ['a millisecond epoch', '1893456000000'],
    ['the first second after the year 9999', '253402300800'],
    ['beyond what a Date can hold', '99999999999999'],
  ];

  it.each(
    formats.flatMap(([format, body, config]) =>
      unstorable.map(([label, value]) => [format, label, body(value as string), config] as const),
    ),
  )(
    '%s: %s is rejected with a reason, not read as a permanent ban',
    (format, _label, text, config) => {
      const result = parseBanList(format, text, config as Record<string, unknown>);

      expect(result.records.map((record) => record.steamId64)).toEqual([GOOD_STEAM]);
      expect(result.skipped).toBe(1);
      expect(result.rejected).toEqual([
        {
          steamId64: STEAM,
          eosId: null,
          rejection: expect.stringMatching(/^expires_at .* outside the years 1 to 9999/),
        },
      ]);
    },
  );

  it.each([
    ['-62135596801', 'the second before the year 1'],
    ['1e300', 'a value beyond what a Date can hold'],
    ['1e999', 'a JSON literal that overflows to Infinity'],
  ])('json_generic: %s (%s) is rejected', (rawExpiry) => {
    const result = parseJsonGeneric(`[{"steam_id64":"${STEAM}","expires_at":${rawExpiry}}]`);
    expect(result.records).toEqual([]);
    expect(result.rejected).toHaveLength(1);
    expect(result.skipped).toBe(1);
  });

  it('battlemetrics_json: a far-negative expires is rejected', () => {
    const result = parseBattlemetrics(
      `{"data":[{"attributes":{"identifiers":[{"type":"steamID","identifier":"${STEAM}"}],"expires":-62135596801}}]}`,
    );
    expect(result.records).toEqual([]);
    expect(result.rejected).toHaveLength(1);
  });

  describe('a digits-only string expires_at is rejected in JSON, where a number is written as a number; a CSV cell is text and stays unix seconds', () => {
    const jsonBody = (expires: string) =>
      JSON.stringify([
        { steam_id64: STEAM, expires_at: expires },
        { steam_id64: GOOD_STEAM, expires_at: 1893456000 },
      ]);
    const bmBody = (expires: string) =>
      JSON.stringify({
        data: [
          { attributes: { identifiers: [{ type: 'steamID', identifier: STEAM }], expires } },
          {
            attributes: {
              identifiers: [{ type: 'steamID', identifier: GOOD_STEAM }],
              expires: 1893456000,
            },
          },
        ],
      });

    it.each([
      ['json_generic', jsonBody('1893456000000')],
      ['json_generic', jsonBody(' 1893456000000 ')],
      ['json_generic', jsonBody('253402300800')],
      ['battlemetrics_json', bmBody('1893456000000')],
      ['json_generic', jsonBody('1893456000')],
      ['json_generic', jsonBody(' 1893456000 ')],
      ['battlemetrics_json', bmBody('1893456000')],
    ])('%s: a numeric string is rejected, not read as a permanent ban', (format, text) => {
      const result = parseBanList(format, text);

      expect(result.records.map((record) => record.steamId64)).toEqual([GOOD_STEAM]);
      expect(result.skipped).toBe(1);
      expect(result.rejected).toEqual([
        {
          steamId64: STEAM,
          eosId: null,
          rejection: expect.stringMatching(
            /^expires_at ".*" is a numeric string, which is not accepted/,
          ),
        },
      ]);
    });

    it('names the string in the rejection, trimmed, and says to write a JSON number', () => {
      const { rejected } = parseJsonGeneric(jsonBody(' 1893456000000 '));
      expect(rejected[0]?.rejection).toBe(
        'expires_at "1893456000000" is a numeric string, which is not accepted; write unix seconds as a JSON number',
      );
    });

    it('reads the same digits written as a JSON number as unix seconds', () => {
      const json = parseJsonGeneric(
        JSON.stringify([{ steam_id64: STEAM, expires_at: 1_893_456_000 }]),
      );
      expect(json.rejected).toEqual([]);
      expect(json.records[0]?.expiresAt).toEqual(new Date(1_893_456_000 * 1000));
    });

    it('keeps reading a date string as a date', () => {
      const json = parseJsonGeneric(
        JSON.stringify([{ steam_id64: STEAM, expires_at: '2030-01-01T00:00:00Z' }]),
      );
      expect(json.records.map((record) => record.expiresAt)).toEqual([
        new Date('2030-01-01T00:00:00.000Z'),
      ]);
    });

    it('keeps the CSV reading: a digits cell is seconds, out of range is rejected', () => {
      const csv = parseCsv(
        `steam,issued,exp\n${STEAM},,1893456000000\n${GOOD_STEAM},,1893456000`,
        csvConfig,
      );
      expect(csv.rejected).toHaveLength(1);
      expect(csv.records[0]?.expiresAt).toEqual(new Date(1_893_456_000 * 1000));
    });

    describe('a short number is a sentinel or a typo, not unix seconds (only 100000000 and above are)', () => {
      const readJson = (expires: string | number) =>
        parseJsonGeneric(JSON.stringify([{ steam_id64: STEAM, expires_at: expires }]));

      it('rejects 2030 instead of reading it as the year 2030 or as 1970', () => {
        const result = readJson(2030);
        expect(result.records).toEqual([]);
        expect(result.rejected).toHaveLength(1);
      });

      it('rejects "20301231", which is no date, instead of reading it as 1970 or as permanent', () => {
        const result = readJson('20301231');
        expect(result.records).toEqual([]);
        expect(result.rejected).toHaveLength(1);
      });

      it.each(['0', '-1', 0, -1])(
        'rejects the "never" sentinel %j instead of reading 1970',
        (sentinel) => {
          expect(readExpiry(sentinel)).toMatchObject({ rejected: true });
          expect(readJson(sentinel).records).toEqual([]);
        },
      );

      it('names the minimum in the rejection of a short number', () => {
        expect(readJson(12_345_678).rejected[0]?.rejection).toBe(
          'expires_at 12345678 is below 100000000 unix seconds; leave it empty for a permanent ban',
        );
      });

      it('reads a 9 or 10 digit number as unix seconds, and the same CSV cell', () => {
        const cell = { digitsAreUnixSeconds: true };
        for (const [digits, iso] of [
          [999_999_999, '2001-09-09T01:46:39.000Z'],
          [100_000_000, '1973-03-03T09:46:40.000Z'],
          [9_999_999_999, '2286-11-20T17:46:39.000Z'],
        ] as const) {
          const expected = { rejected: false, expiresAt: new Date(iso) };
          expect(readExpiry(digits)).toEqual(expected);
          expect(readExpiry(String(digits), cell)).toEqual(expected);
        }
      });

      it('rejects 13 digits, a millisecond epoch, as a number and as a CSV cell', () => {
        expect(readExpiry(1_893_456_000_000)).toMatchObject({ rejected: true });
        expect(readExpiry('1893456000000', { digitsAreUnixSeconds: true })).toMatchObject({
          rejected: true,
        });
      });

      it('rejects the same short cell in CSV, which used to be read as 1970', () => {
        const csv = parseCsv(`steam,issued,exp\n${STEAM},,2030`, csvConfig);
        expect(csv.records).toEqual([]);
        expect(csv.rejected).toHaveLength(1);
      });
    });

    it('caps the digits quoted in a rejection so a pathological value cannot bloat the log', () => {
      const digits = '9'.repeat(100);
      const json = parseJsonGeneric(JSON.stringify([{ steam_id64: STEAM, expires_at: digits }]));
      expect(json.rejected[0]?.rejection).toBe(
        `expires_at "${'9'.repeat(40)}" is a numeric string, which is not accepted; write unix seconds as a JSON number`,
      );
      const csv = parseCsv(`steam,issued,exp\n${STEAM},,${digits}`, csvConfig);
      expect(csv.rejected[0]?.rejection).toBe(
        `expires_at ${'9'.repeat(40)} is outside the years 1 to 9999 as unix seconds`,
      );
    });
  });

  it('still reads an absent, null or empty expiry as a permanent ban', () => {
    const json = parseJsonGeneric(
      JSON.stringify([{ steam_id64: STEAM }, { steam_id64: GOOD_STEAM, expires_at: null }]),
    );
    expect(json.records.map((record) => record.expiresAt)).toEqual([null, null]);
    expect(json.rejected).toEqual([]);
    const csv = parseCsv(`steam,exp\n${STEAM},`, csvConfig);
    expect(csv.records[0]?.expiresAt).toBeNull();
    expect(csv.rejected).toEqual([]);
  });

  describe('a present expires_at that is not a readable date is rejected, never read as permanent', () => {
    const jsonBody = (expires: unknown) =>
      JSON.stringify([
        { steam_id64: STEAM, expires_at: expires },
        { steam_id64: GOOD_STEAM, expires_at: 1893456000 },
      ]);
    const bmBody = (expires: unknown) =>
      JSON.stringify({
        data: [
          { attributes: { identifiers: [{ type: 'steamID', identifier: STEAM }], expires } },
          {
            attributes: {
              identifiers: [{ type: 'steamID', identifier: GOOD_STEAM }],
              expires: 1893456000,
            },
          },
        ],
      });
    const unreadable: unknown[] = [
      'never',
      '2026-13-45',
      '31.12.2026',
      '1893456000',
      true,
      false,
      {},
      [],
    ];

    it.each(
      unreadable.flatMap((value) => [
        ['json_generic', JSON.stringify(value), jsonBody(value)] as const,
        ['battlemetrics_json', JSON.stringify(value), bmBody(value)] as const,
      ]),
    )(
      '%s: %s is rejected, counted as skipped and not stored as permanent',
      (format, _value, text) => {
        const result = parseBanList(format, text);

        expect(result.records.map((record) => record.steamId64)).toEqual([GOOD_STEAM]);
        expect(result.skipped).toBe(1);
        expect(result.rejected).toEqual([
          {
            steamId64: STEAM,
            eosId: null,
            rejection: expect.stringMatching(
              /^expires_at .* (is not a readable date|is a numeric string, which is not accepted.*)$/,
            ),
          },
        ]);
      },
    );

    it.each(['never', '2026-13-45', '31.12.2026', 'Permanent 1', 'true', '{}'])(
      'csv: the cell "%s" is rejected, counted as skipped and not stored as permanent',
      (cell) => {
        const result = parseCsv(
          `steam,issued,exp\n${STEAM},,${cell}\n${GOOD_STEAM},,1893456000`,
          csvConfig,
        );

        expect(result.records.map((record) => record.steamId64)).toEqual([GOOD_STEAM]);
        expect(result.skipped).toBe(1);
        expect(result.rejected).toEqual([
          {
            steamId64: STEAM,
            eosId: null,
            rejection: expect.stringMatching(/^expires_at .* is not a readable date$/),
          },
        ]);
      },
    );

    it('csv: a quoted cell is rejected like a bare one', () => {
      const result = parseCsv(`steam,issued,exp\n${STEAM},,"never, ever"`, csvConfig);
      expect(result.records).toEqual([]);
      expect(result.rejected).toHaveLength(1);
    });

    it('names the value in the rejection and caps what it quotes', () => {
      expect(readExpiry('never')).toEqual({
        rejected: true,
        rejection: 'expires_at "never" is not a readable date',
      });
      expect(readExpiry(true)).toEqual({
        rejected: true,
        rejection: 'expires_at true is not a readable date',
      });
      expect(readExpiry({ until: 'never' })).toEqual({
        rejected: true,
        rejection: 'expires_at {"until":"never"} is not a readable date',
      });
      const quoted = readExpiry('x'.repeat(100));
      expect(quoted).toMatchObject({ rejected: true });
      expect((quoted as { rejection: string }).rejection).toBe(
        `expires_at ${JSON.stringify('x'.repeat(100)).slice(0, 40)} is not a readable date`,
      );
    });

    it('reads a date string with surrounding spaces as that date', () => {
      expect(readExpiry(' 2026-01-02 03:04:05 ')).toEqual({
        rejected: false,
        expiresAt: new Date('2026-01-02T03:04:05.000Z'),
      });
    });

    it.each(['203012', '9999999999999999'])(
      'rejects the string "%s", a date Postgres cannot store',
      (value) => {
        expect(readExpiry(value)).toMatchObject({ rejected: true });
      },
    );

    it('rejects a parsed date outside the years 1 to 9999, which would fail the whole sync', () => {
      expect(readExpiry('9999-12-31T23:59:59-01:00')).toEqual({
        rejected: true,
        rejection: 'expires_at "9999-12-31T23:59:59-01:00" is outside the years 1 to 9999',
      });
      expect(readExpiry('+010000-01-01T00:00:00Z')).toEqual({
        rejected: true,
        rejection: 'expires_at "+010000-01-01T00:00:00Z" is not a readable date',
      });
    });

    it.each([
      ['missing', undefined],
      ['null', null],
      ['empty', ''],
      ['whitespace only', ' \t\n '],
    ])(
      'json_generic and battlemetrics_json: a %s expires_at stays a permanent ban',
      (_label, expires) => {
        const record =
          expires === undefined
            ? { steam_id64: STEAM }
            : { steam_id64: STEAM, expires_at: expires };
        const json = parseJsonGeneric(JSON.stringify([record]));
        const bm = parseBattlemetrics(
          JSON.stringify({
            data: [
              {
                attributes: {
                  identifiers: [{ type: 'steamID', identifier: STEAM }],
                  ...(expires === undefined ? {} : { expires }),
                },
              },
            ],
          }),
        );

        for (const result of [json, bm]) {
          expect(result.rejected).toEqual([]);
          expect(result.skipped).toBe(0);
          expect(result.records[0]?.expiresAt).toBeNull();
        }
      },
    );

    it('csv: an empty or whitespace-only cell stays a permanent ban', () => {
      const result = parseCsv(`steam,issued,exp\n${STEAM},,\n${GOOD_STEAM},,   `, csvConfig);
      expect(result.rejected).toEqual([]);
      expect(result.skipped).toBe(0);
      expect(result.records.map((record) => record.expiresAt)).toEqual([null, null]);
    });

    it('csv: a row with no expires_at column mapped stays a permanent ban', () => {
      const result = parseCsv(`steam\n${STEAM}`, { csv: { columns: { steam_id64: 'steam' } } });
      expect(result.rejected).toEqual([]);
      expect(result.records[0]?.expiresAt).toBeNull();
    });

    it('does not touch issued_at: an unreadable one stays a null date on an accepted record', () => {
      const result = parseJsonGeneric(
        JSON.stringify([{ steam_id64: STEAM, issued_at: 'yesterday', expires_at: 1893456000 }]),
      );
      expect(result.rejected).toEqual([]);
      expect(result.records[0]).toMatchObject({
        issuedAt: null,
        expiresAt: new Date(1_893_456_000 * 1000),
      });
    });

    it('keeps reading issued_at as before, because it is part of the dedup key of a stored ban', () => {
      const issuedAt = (value: string) =>
        parseJsonGeneric(
          JSON.stringify([{ steam_id64: STEAM, issued_at: value, expires_at: 1893456000 }]),
        ).records[0]?.issuedAt;
      expect(issuedAt('05.06.2030')).toEqual(new Date('05.06.2030'));
      expect(issuedAt('Jun 5 2030')).toEqual(new Date('Jun 5 2030'));
      expect(issuedAt('2030-06-05 12:00:00')).toEqual(new Date('2030-06-05T12:00:00.000Z'));
      const csv = parseCsv(`steam,issued,exp\n${STEAM},Jun 5 2030,1893456000`, csvConfig);
      expect(csv.records[0]?.issuedAt).toEqual(new Date('Jun 5 2030'));
    });

    it('refuses a body whose every row has an unreadable expiry and names the cause', () => {
      expect(() => parseBanList('json_generic', jsonBody('never').replace(/,\{.*\}/, ''))).toThrow(
        /json_generic: none of the 1 rows parsed into a ban.*expires_at "never" is not a readable date/,
      );
    });
  });

  it('keeps the first and last storable second as dates, the first as an ISO string', () => {
    const result = parseJsonGeneric(
      JSON.stringify([
        { steam_id64: STEAM, expires_at: '0001-01-01T00:00:00Z' },
        { steam_id64: GOOD_STEAM, expires_at: 253_402_300_799 },
      ]),
    );
    expect(result.rejected).toEqual([]);
    expect(result.records.map((record) => record.expiresAt?.toISOString())).toEqual([
      '0001-01-01T00:00:00.000Z',
      '9999-12-31T23:59:59.000Z',
    ]);
  });

  it('rejects the first storable second as unix seconds, which is below the minimum', () => {
    const result = parseJsonGeneric(
      JSON.stringify([{ steam_id64: STEAM, expires_at: -62_135_596_800 }]),
    );
    expect(result.records).toEqual([]);
    expect(result.rejected).toHaveLength(1);
  });

  it('refuses a body whose every row is rejected and names the cause', () => {
    const text = JSON.stringify([{ steam_id64: STEAM, expires_at: 1893456000000 }]);
    expect(() => parseBanList('json_generic', text)).toThrow(
      /json_generic: none of the 1 rows parsed into a ban.*expires_at 1893456000000 is outside the years 1 to 9999/,
    );
  });

  it('turns an unparseable number into null in unixSecondsToDate and a rejection in readExpiry', () => {
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(unixSecondsToDate(value)).toBeNull();
      expect(readExpiry(value)).toMatchObject({ rejected: true });
    }
  });
});
