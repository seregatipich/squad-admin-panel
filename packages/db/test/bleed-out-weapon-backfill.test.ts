import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BLEED_OUT_WINDOW_SECONDS,
  type BleedOutBackfillOptions,
  backfillBleedOutWeapons,
} from '../src/combat/bleed-out-weapon-backfill.js';
import { describeIfDb } from './helpers/describe-if.js';
import {
  createIsolatedPackageTestDatabase,
  type IsolatedPackageTestDatabase,
} from './helpers/isolated-database.js';

const DATABASE_URL = process.env.DATABASE_URL;
const PAWN = 'BP_Soldier_RU_Medic';

let database: IsolatedPackageTestDatabase | undefined;
let sql: postgres.Sql;
let serverId: string;
let dayCounter = 0;

interface Hit {
  type: 'wound' | 'damage' | 'revive' | 'death';
  /** Seconds after the scenario's start. */
  at: number;
  attacker: string | null;
  /** Player id of the victim; `null` for a victim the roster did not resolve. */
  victim: string | null;
  victimName: string;
  weapon: string | null;
  teamkill?: boolean;
  /** Skip the `events` row that the worker writes next to every combat row. */
  withoutEvent?: boolean;
  /** Server of the row; default: the server of the file. */
  server?: string;
}

function hit(
  type: Hit['type'],
  at: number,
  attacker: string | null,
  victim: string | null,
  weapon: string | null,
  extra: Partial<Hit> = {},
): Hit {
  return { type, at, attacker, victim, victimName: 'Victim', weapon, ...extra };
}

async function newPlayer(): Promise<string> {
  const id = randomUUID();
  const hex = id.replaceAll('-', '');
  await sql`
    INSERT INTO players (id, eos_id, steam_id64, canonical_name, canonical_name_normalized)
    VALUES (${id}, ${hex}, ${`7656119${String(++dayCounter).padStart(10, '0')}`}::bigint, ${hex}, ${hex})`;
  return id;
}

async function newServer(label: string): Promise<string> {
  const id = randomUUID();
  await sql`INSERT INTO servers (id, display_name, slug) VALUES (${id}, ${label}, ${`${label}-${id}`})`;
  return id;
}

/** A scenario owns a day of its own, so no two of them can pair a hit with a foreign death. */
function scenarioStart(): string {
  const start = new Date(Date.UTC(2026, 6, 1, 12) + ++dayCounter * 86_400_000);
  return start.toISOString();
}

async function seed(start: string, hits: Hit[]): Promise<void> {
  for (const row of hits) {
    const at = new Date(Date.parse(start) + row.at * 1000).toISOString();
    const rowServer = row.server ?? serverId;
    await sql`
      INSERT INTO combat_events (event_type, server_id, attacker_player_id, victim_player_id, weapon, is_teamkill, occurred_at)
      VALUES (${row.type}, ${rowServer}, ${row.attacker}, ${row.victim}, ${row.weapon}, ${row.teamkill ?? false}, ${at})`;
    if (row.withoutEvent) continue;
    const payload =
      row.type === 'revive'
        ? { revived_player_id: row.victim, revived_name: row.victimName }
        : {
            attacker_player_id: row.attacker,
            victim_player_id: row.victim,
            victim_name: row.victimName,
            weapon: row.weapon,
          };
    await sql`
      INSERT INTO events (event_id, server_id, occurred_at, kind, payload)
      VALUES (${randomUUID()}, ${rowServer}, ${at}, ${`combat_${row.type}`}, ${sql.json(payload)})`;
  }
}

/** The weapons of the death rows that started at `start`, oldest first. */
async function deaths(start: string): Promise<{ weapon: string | null; teamkill: boolean }[]> {
  const rows = await sql<{ weapon: string | null; is_teamkill: boolean }[]>`
    SELECT weapon, is_teamkill FROM combat_events
    WHERE event_type = 'death' AND occurred_at >= ${start}
      AND occurred_at < (${start}::timestamptz + interval '1 day')
    ORDER BY occurred_at, id`;
  return rows.map((row) => ({ weapon: row.weapon, teamkill: row.is_teamkill }));
}

const apply = (options: BleedOutBackfillOptions = {}) =>
  backfillBleedOutWeapons(sql, { apply: true, writeDump: async () => undefined, ...options });

beforeAll(async () => {
  if (!DATABASE_URL) return;
  database = await createIsolatedPackageTestDatabase(DATABASE_URL, 'bleed_out_backfill');
  // A session time zone away from UTC must not move the month bounds of the backfill.
  sql = postgres(database.url, {
    max: 2,
    onnotice: () => undefined,
    connection: { TimeZone: 'America/Los_Angeles' },
  });
  serverId = randomUUID();
  await sql`INSERT INTO servers (id, display_name, slug) VALUES (${serverId}, 'Backfill', ${`bf-${serverId}`})`;
});

afterAll(async () => {
  await sql?.end({ timeout: 5 });
  await database?.drop();
});

describeIfDb('backfillBleedOutWeapons: retention (#184)', () => {
  it('reports the oldest retained rows and the unresolved deaths next to the edge', async () => {
    const [a, v] = [await newPlayer(), await newPlayer()] as [string, string];
    const edge = '2026-05-31T22:00:00.000Z';
    await seed(edge, [hit('death', 10, a, v, PAWN)]);

    const report = await backfillBleedOutWeapons(sql);

    expect(new Date(report.oldestCombatEvent ?? '').toISOString()).toBe('2026-05-31T22:00:10.000Z');
    expect(report.unresolvedAtRetentionEdge).toBe(1);
    expect(report.months).toEqual([
      { month: '2026-05-01', candidates: 1, resolvedById: 0, resolvedByName: 0, unresolved: 1 },
    ]);
  });
});

describeIfDb('backfillBleedOutWeapons: by player id (#184)', () => {
  it('credits the death to the last real-weapon hit of the same attacker', async () => {
    const [a, v] = [await newPlayer(), await newPlayer()] as [string, string];
    const start = scenarioStart();
    await seed(start, [
      hit('damage', 0, a, v, 'BP_AK74M'),
      hit('damage', 5, a, v, 'BP_Glock17'),
      hit('death', 20, a, v, PAWN),
    ]);

    const report = await apply();

    expect(await deaths(start)).toEqual([{ weapon: 'BP_Glock17', teamkill: false }]);
    expect(report.rowsChanged).toBe(1);
  });

  it('keeps the teamkill flag of the death it changes', async () => {
    const [a, v] = [await newPlayer(), await newPlayer()] as [string, string];
    const start = scenarioStart();
    await seed(start, [
      hit('wound', 0, a, v, 'BP_AK74M', { teamkill: true }),
      hit('death', 20, a, v, PAWN, { teamkill: true }),
    ]);

    await apply();

    expect(await deaths(start)).toEqual([{ weapon: 'BP_AK74M', teamkill: true }]);
  });

  it('is not blocked by a death of the same victim on another server', async () => {
    const [a, v] = [await newPlayer(), await newPlayer()] as [string, string];
    const start = scenarioStart();
    await seed(start, [
      hit('wound', 0, a, v, 'BP_AK74M', { withoutEvent: true }),
      hit('death', 20, a, v, PAWN, { withoutEvent: true }),
    ]);
    const otherServer = randomUUID();
    await sql`INSERT INTO servers (id, display_name, slug) VALUES (${otherServer}, 'Other', ${`other-${otherServer}`})`;
    await sql`
      INSERT INTO combat_events (event_type, server_id, attacker_player_id, victim_player_id, weapon, occurred_at)
      VALUES ('death', ${otherServer}, ${a}, ${v}, 'BP_M67Frag', ${new Date(Date.parse(start) + 10_000).toISOString()})`;

    await apply();

    expect((await deaths(start)).map((row) => row.weapon)).toEqual(['BP_M67Frag', 'BP_AK74M']);
  });

  it.each([
    [
      'a hit by another attacker only',
      async (a: string, v: string) => [
        hit('wound', 0, await newPlayer(), v, 'BP_M4'),
        hit('death', 20, a, v, PAWN),
      ],
    ],
    [
      'a revive between the hit and the death',
      async (a: string, v: string) => [
        hit('wound', 0, a, v, 'BP_AK74M'),
        hit('revive', 5, await newPlayer(), v, null),
        hit('death', 20, a, v, PAWN),
      ],
    ],
    [
      'an earlier death of the victim between the hit and the death',
      async (a: string, v: string) => [
        hit('wound', 0, a, v, 'BP_AK74M'),
        hit('death', 5, a, v, 'BP_M67Frag'),
        hit('death', 20, a, v, PAWN),
      ],
    ],
    [
      'a hit older than the window',
      async (a: string, v: string) => [
        hit('wound', 0, a, v, 'BP_AK74M'),
        hit('death', BLEED_OUT_WINDOW_SECONDS + 1, a, v, PAWN),
      ],
    ],
    [
      'a wound that is itself a pawn class',
      async (a: string, v: string) => [
        hit('wound', 0, a, v, null),
        hit('wound', 1, a, v, PAWN),
        hit('death', 20, a, v, PAWN),
      ],
    ],
  ])('leaves the pawn class when there is %s', async (_label, build) => {
    const [a, v] = [await newPlayer(), await newPlayer()] as [string, string];
    const start = scenarioStart();
    const hits = await build(a, v);
    await seed(start, hits);

    await apply();

    expect((await deaths(start)).at(-1)?.weapon).toBe(PAWN);
  });

  it('credits a hit exactly at the end of the window', async () => {
    const [a, v] = [await newPlayer(), await newPlayer()] as [string, string];
    const start = scenarioStart();
    await seed(start, [
      hit('wound', 0, a, v, 'BP_AK74M'),
      hit('death', BLEED_OUT_WINDOW_SECONDS, a, v, PAWN),
    ]);

    await apply();

    expect((await deaths(start))[0]?.weapon).toBe('BP_AK74M');
  });

  it('changes only deaths that carry a pawn class and an attacker row, a self hit included', async () => {
    const [a, v, w] = [await newPlayer(), await newPlayer(), await newPlayer()] as [
      string,
      string,
      string,
    ];
    const start = '2026-03-10T12:00:00.000Z';
    await seed(start, [
      hit('wound', 0, a, a, 'BP_M67Frag'),
      hit('death', 10, a, a, PAWN),
      hit('wound', 20, a, v, 'BP_AK74M'),
      hit('death', 30, null, v, PAWN),
      hit('death', 40, a, v, 'BP_M67Frag'),
      hit('wound', 50, a, w, 'BP_M4'),
      hit('death', 60, a, w, PAWN),
    ]);

    const report = await apply({ fromMonth: '2026-03', toMonth: '2026-03' });

    expect((await deaths(start)).map((row) => row.weapon)).toEqual([
      'BP_M67Frag',
      PAWN,
      'BP_M67Frag',
      'BP_M4',
    ]);
    expect(report.months).toEqual([
      { month: '2026-03-01', candidates: 2, resolvedById: 0, resolvedByName: 2, unresolved: 0 },
    ]);
  });

  it('does not use a hit logged on another server', async () => {
    const [a, v] = [await newPlayer(), await newPlayer()] as [string, string];
    const start = scenarioStart();
    const otherServer = await newServer('hit-elsewhere');
    await seed(start, [
      hit('wound', 0, a, v, 'BP_AK74M', { server: otherServer, withoutEvent: true }),
      hit('death', 20, a, v, PAWN, { withoutEvent: true }),
    ]);

    await apply();

    expect((await deaths(start))[0]?.weapon).toBe(PAWN);
  });

  it('pairs a hit with the death across a month boundary', async () => {
    const [a, v] = [await newPlayer(), await newPlayer()] as [string, string];
    await seed('2026-06-30T23:59:50.000Z', [
      hit('wound', 0, a, v, 'BP_AK74M'),
      hit('death', 15, a, v, PAWN),
    ]);

    await apply();

    const [row] = await sql<{ weapon: string }[]>`
      SELECT weapon FROM combat_events
      WHERE event_type = 'death' AND victim_player_id = ${v}`;
    expect(row?.weapon).toBe('BP_AK74M');
  });
});

describeIfDb('backfillBleedOutWeapons: by victim name (#184)', () => {
  it('resolves a victim the roster did not know through the name in events', async () => {
    const a = await newPlayer();
    const start = scenarioStart();
    await seed(start, [
      hit('wound', 0, a, null, 'BP_AK74M', { victimName: 'Ghost One' }),
      hit('death', 20, a, null, PAWN, { victimName: '  ghost   ONE' }),
    ]);

    const report = await apply();

    expect(await deaths(start)).toEqual([{ weapon: 'BP_AK74M', teamkill: false }]);
    expect(report.months.reduce((sum, month) => sum + month.resolvedByName, 0)).toBe(1);
  });

  it('resolves a death whose own hit was stored without a victim id', async () => {
    const [a, v] = [await newPlayer(), await newPlayer()] as [string, string];
    const start = scenarioStart();
    await seed(start, [
      hit('wound', 0, a, null, 'BP_AK74M', { victimName: 'Late Joiner' }),
      hit('death', 20, a, v, PAWN, { victimName: 'Late Joiner' }),
    ]);

    await apply();

    expect((await deaths(start))[0]?.weapon).toBe('BP_AK74M');
  });

  it('credits a hit exactly at the end of the window and not one second later', async () => {
    const a = await newPlayer();
    const start = scenarioStart();
    await seed(start, [
      hit('wound', 0, a, null, 'BP_AK74M', { victimName: 'Edge In' }),
      hit('death', BLEED_OUT_WINDOW_SECONDS, a, null, PAWN, { victimName: 'Edge In' }),
      hit('wound', 1000, a, null, 'BP_M4', { victimName: 'Edge Out' }),
      hit('death', 1000 + BLEED_OUT_WINDOW_SECONDS + 1, a, null, PAWN, { victimName: 'Edge Out' }),
    ]);

    await apply();

    expect((await deaths(start)).map((row) => row.weapon)).toEqual(['BP_AK74M', PAWN]);
  });

  it('pairs a hit with the death across a month boundary', async () => {
    const a = await newPlayer();
    const start = '2026-08-31T23:59:50.000Z';
    await seed(start, [
      hit('wound', 0, a, null, 'BP_AK74M', { victimName: 'Ghost Border' }),
      hit('death', 15, a, null, PAWN, { victimName: 'Ghost Border' }),
    ]);

    await apply();

    const [row] = await sql<{ weapon: string }[]>`
      SELECT weapon FROM combat_events WHERE event_type = 'death' AND occurred_at = '2026-09-01T00:00:05Z'`;
    expect(row?.weapon).toBe('BP_AK74M');
  });

  it('does not use a hit logged on another server', async () => {
    const a = await newPlayer();
    const start = scenarioStart();
    const otherServer = await newServer('name-hit-elsewhere');
    await seed(start, [
      hit('wound', 0, a, null, 'BP_AK74M', { victimName: 'Far Ghost', server: otherServer }),
      hit('death', 20, a, null, PAWN, { victimName: 'Far Ghost' }),
    ]);

    await apply();

    expect((await deaths(start))[0]?.weapon).toBe(PAWN);
  });

  it('does not give a death the weapon found for another victim killed in the same millisecond', async () => {
    const [a, known] = [await newPlayer(), await newPlayer()] as [string, string];
    const start = scenarioStart();
    await seed(start, [
      hit('death', 20, a, known, PAWN, { victimName: 'Plain Known' }),
      hit('wound', 0, a, null, 'BP_AK74M', { victimName: 'Ghost Twin' }),
      hit('death', 20, a, null, PAWN, { victimName: 'Ghost Twin' }),
    ]);

    await apply();

    expect((await deaths(start)).map((row) => row.weapon)).toEqual([PAWN, 'BP_AK74M']);
  });

  it.each([
    [
      'another victim name',
      (a: string) => [
        hit('wound', 0, a, null, 'BP_AK74M', { victimName: 'Somebody Else' }),
        hit('death', 20, a, null, PAWN, { victimName: 'Ghost Two' }),
      ],
    ],
    [
      'a revive of that name',
      (a: string) => [
        hit('wound', 0, a, null, 'BP_AK74M', { victimName: 'Ghost Three' }),
        hit('revive', 5, null, null, null, { victimName: 'Ghost Three' }),
        hit('death', 20, a, null, PAWN, { victimName: 'Ghost Three' }),
      ],
    ],
    [
      'no events row at all',
      (a: string) => [
        hit('wound', 0, a, null, 'BP_AK74M', { victimName: 'Ghost Four', withoutEvent: true }),
        hit('death', 20, a, null, PAWN, { victimName: 'Ghost Four', withoutEvent: true }),
      ],
    ],
  ])('leaves the pawn class for %s', async (_label, build) => {
    const a = await newPlayer();
    const start = scenarioStart();
    await seed(start, build(a));

    await apply();

    expect((await deaths(start)).at(-1)?.weapon).toBe(PAWN);
  });

  it('leaves a death alone when its events disagree about the weapon', async () => {
    const a = await newPlayer();
    const start = scenarioStart();
    await seed(start, [
      hit('wound', 0, a, null, 'BP_AK74M', { victimName: 'Twin One' }),
      hit('wound', 1, a, null, 'BP_M4', { victimName: 'Twin Two' }),
      hit('death', 20, a, null, PAWN, { victimName: 'Twin One' }),
      hit('death', 20, a, null, PAWN, { victimName: 'Twin Two' }),
    ]);

    const report = await apply();

    expect((await deaths(start)).map((row) => row.weapon)).toEqual([PAWN, PAWN]);
    expect(report.rowsChanged).toBe(0);
  });
});

describeIfDb('backfillBleedOutWeapons: the wound that downed the victim wins (#184)', () => {
  type Mode = 'by id' | 'by name';
  /** The victim of a scenario, as the id pass or the name pass sees it. */
  async function victimFor(mode: Mode): Promise<{ id: string | null; extra: Partial<Hit> }> {
    // Without events rows the name pass cannot rescue what the id pass gets wrong.
    if (mode === 'by id') return { id: await newPlayer(), extra: { withoutEvent: true } };
    return { id: null, extra: { victimName: `Ghost ${++dayCounter}` } };
  }

  const modes: Mode[] = ['by id', 'by name'];

  it.each(modes)('ignores damage dealt to the downed victim (%s)', async (mode) => {
    const [a, { id, extra }] = [await newPlayer(), await victimFor(mode)] as [
      string,
      Awaited<ReturnType<typeof victimFor>>,
    ];
    const start = scenarioStart();
    await seed(start, [
      hit('wound', 0, a, id, 'BP_AK74M', extra),
      hit('damage', 5, a, id, 'BP_Glock17', extra),
      hit('death', 20, a, id, PAWN, extra),
    ]);

    await apply();

    expect((await deaths(start))[0]?.weapon).toBe('BP_AK74M');
  });

  it.each(modes)(
    'keeps damage dealt before another player downed the victim (%s)',
    async (mode) => {
      const [a, b, { id, extra }] = [
        await newPlayer(),
        await newPlayer(),
        await victimFor(mode),
      ] as [string, string, Awaited<ReturnType<typeof victimFor>>];
      const start = scenarioStart();
      await seed(start, [
        hit('damage', 0, a, id, 'BP_Glock17', extra),
        hit('wound', 3, b, id, 'BP_M4', extra),
        hit('damage', 5, a, id, 'BP_AK74M', extra),
        hit('death', 20, a, id, PAWN, extra),
      ]);

      await apply();

      expect((await deaths(start))[0]?.weapon).toBe('BP_Glock17');
    },
  );

  it.each(modes)('counts a downing wound caused by a pawn class too (%s)', async (mode) => {
    const [a, { id, extra }] = [await newPlayer(), await victimFor(mode)] as [
      string,
      Awaited<ReturnType<typeof victimFor>>,
    ];
    const start = scenarioStart();
    await seed(start, [
      hit('wound', 0, null, id, PAWN, extra),
      hit('damage', 5, a, id, 'BP_Glock17', extra),
      hit('death', 20, a, id, PAWN, extra),
    ]);

    await apply();

    expect((await deaths(start))[0]?.weapon).toBe(PAWN);
  });

  it.each(modes)('ignores damage up to the end of the downing window only (%s)', async (mode) => {
    const [a, b, { id, extra }] = [await newPlayer(), await newPlayer(), await victimFor(mode)] as [
      string,
      string,
      Awaited<ReturnType<typeof victimFor>>,
    ];
    const start = scenarioStart();
    const second = BLEED_OUT_WINDOW_SECONDS + 10_000;
    await seed(start, [
      hit('wound', 0, b, id, 'BP_M4', extra),
      hit('damage', BLEED_OUT_WINDOW_SECONDS, a, id, 'BP_Glock17', extra),
      hit('death', BLEED_OUT_WINDOW_SECONDS + 4, a, id, PAWN, extra),
      hit('revive', second - 1, b, id, null, extra),
      hit('wound', second, b, id, 'BP_M4', extra),
      hit('damage', second + BLEED_OUT_WINDOW_SECONDS + 1, a, id, 'BP_Glock17', extra),
      hit('death', second + BLEED_OUT_WINDOW_SECONDS + 5, a, id, PAWN, extra),
    ]);

    await apply();

    expect((await deaths(start)).map((row) => row.weapon)).toEqual([PAWN, 'BP_Glock17']);
  });

  it('sees a downing wound from before the previous month boundary when pairing by name', async () => {
    const [a, b] = [await newPlayer(), await newPlayer()] as [string, string];
    const extra = { victimName: 'Ghost Border Down' };
    await seed('2026-04-30T23:50:10.000Z', [
      hit('wound', 0, b, null, 'BP_M4', extra),
      hit('damage', BLEED_OUT_WINDOW_SECONDS, a, null, 'BP_Glock17', extra),
      hit('death', 595, a, null, PAWN, extra),
    ]);

    await apply();

    const [row] = await sql<{ weapon: string }[]>`
      SELECT weapon FROM combat_events WHERE event_type = 'death' AND occurred_at = '2026-05-01T00:00:05Z'`;
    expect(row?.weapon).toBe(PAWN);
  });

  it.each(modes)('counts damage dealt after a revive (%s)', async (mode) => {
    const [a, b, { id, extra }] = [await newPlayer(), await newPlayer(), await victimFor(mode)] as [
      string,
      string,
      Awaited<ReturnType<typeof victimFor>>,
    ];
    const start = scenarioStart();
    await seed(start, [
      hit('wound', 0, b, id, 'BP_M4', extra),
      hit('revive', 3, b, id, null, extra),
      hit('damage', 5, a, id, 'BP_Glock17', extra),
      hit('death', 20, a, id, PAWN, extra),
    ]);

    await apply();

    expect((await deaths(start))[0]?.weapon).toBe('BP_Glock17');
  });
});

describeIfDb('backfillBleedOutWeapons: a world or match change ends the wound state (#184)', () => {
  /** What the pipeline stores when a new round or a server exit starts over; see `seedBarrier`. */
  const barriers = [
    'a matches row that starts',
    'a match.started event',
    'a server.stopped event',
    'a server.crashed event',
    'a round closed by a world change',
  ] as const;
  type Barrier = (typeof barriers)[number];

  async function seedBarrier(
    barrier: Barrier,
    start: string,
    at: number,
    server = serverId,
  ): Promise<void> {
    const instant = (seconds: number) => new Date(Date.parse(start) + seconds * 1000).toISOString();
    if (barrier === 'a matches row that starts') {
      await sql`
        INSERT INTO matches (server_id, started_at, ended_at, end_reason)
        VALUES (${server}, ${instant(at)}, ${instant(at + 60)}, 'ended')`;
    } else if (barrier === 'a round closed by a world change') {
      await sql`
        INSERT INTO matches (server_id, started_at, ended_at, end_reason)
        VALUES (${server}, ${instant(at - 3000)}, ${instant(at)}, 'server_restarted')`;
    } else {
      const kind = barrier === 'a match.started event' ? 'match.started' : barrier.split(' ')[1];
      await sql`
        INSERT INTO events (event_id, server_id, occurred_at, kind, payload)
        VALUES (${randomUUID()}, ${server}, ${instant(at)}, ${kind ?? ''}, ${sql.json({})})`;
    }
  }

  /** Whether the victim is known by id, and whether the pipeline stored `events` rows for it. */
  const victims = ['by id', 'by name'] as const;
  async function victimFor(mode: (typeof victims)[number]): Promise<[string | null, Partial<Hit>]> {
    return mode === 'by id'
      ? [await newPlayer(), { withoutEvent: true }]
      : [null, { victimName: `Ghost ${++dayCounter}` }];
  }

  describe.each(victims)('victim %s', (mode) => {
    it.each(barriers)('does not credit a hit from before %s', async (barrier) => {
      const [a, [victim, extra]] = [await newPlayer(), await victimFor(mode)] as const;
      const start = scenarioStart();
      await seed(start, [
        hit('wound', 10, a, victim, 'BP_AK74M', extra),
        hit('death', 120, a, victim, PAWN, extra),
      ]);
      await seedBarrier(barrier, start, 30);

      const report = await apply();

      expect((await deaths(start))[0]?.weapon).toBe(PAWN);
      expect(report.rowsChanged).toBe(0);
    });

    it.each(barriers)('keeps a hit from after %s', async (barrier) => {
      const [a, [victim, extra]] = [await newPlayer(), await victimFor(mode)] as const;
      const start = scenarioStart();
      await seed(start, [
        hit('wound', 40, a, victim, 'BP_AK74M', extra),
        hit('death', 120, a, victim, PAWN, extra),
      ]);
      await seedBarrier(barrier, start, 30);

      await apply();

      expect((await deaths(start))[0]?.weapon).toBe('BP_AK74M');
    });

    it.each(barriers)('sees %s from the month before the death', async (barrier) => {
      const [a, [victim, extra], server] = [
        await newPlayer(),
        await victimFor(mode),
        await newServer('month-border'),
      ] as const;
      // The wound and the barrier are in February, the death in March.
      const start = '2026-02-28T23:59:00.000Z';
      await seed(start, [
        hit('wound', 10, a, victim, 'BP_AK74M', { ...extra, server }),
        hit('death', 100, a, victim, PAWN, { ...extra, server }),
      ]);
      await seedBarrier(barrier, start, 30, server);

      await apply();

      const [row] = await sql<{ weapon: string }[]>`
        SELECT weapon FROM combat_events
        WHERE event_type = 'death' AND server_id = ${server}`;
      expect(row?.weapon).toBe(PAWN);
    });

    it('does not take a barrier of another server into account', async () => {
      const [a, [victim, extra]] = [await newPlayer(), await victimFor(mode)] as const;
      const start = scenarioStart();
      const other = await newServer('barrier-other');
      await seed(start, [
        hit('wound', 10, a, victim, 'BP_AK74M', extra),
        hit('death', 120, a, victim, PAWN, extra),
      ]);
      await sql`
        INSERT INTO matches (server_id, started_at, ended_at, end_reason)
        VALUES (${other}, ${new Date(Date.parse(start) + 30_000).toISOString()},
                ${new Date(Date.parse(start) + 90_000).toISOString()}, 'ended')`;

      await apply();

      expect((await deaths(start))[0]?.weapon).toBe('BP_AK74M');
    });

    it('keeps a hit across the end of a round that no world change followed', async () => {
      const [a, [victim, extra]] = [await newPlayer(), await victimFor(mode)] as const;
      const start = scenarioStart();
      await seed(start, [
        hit('wound', 10, a, victim, 'BP_AK74M', extra),
        hit('death', 120, a, victim, PAWN, extra),
      ]);
      await sql`
        INSERT INTO matches (server_id, started_at, ended_at, end_reason)
        VALUES (${serverId}, ${new Date(Date.parse(start) - 3_000_000).toISOString()},
                ${new Date(Date.parse(start) + 30_000).toISOString()}, 'ended')`;

      await apply();

      expect((await deaths(start))[0]?.weapon).toBe('BP_AK74M');
    });

    it('treats damage after a world change as no longer dealt to a downed victim', async () => {
      const [a, b, [victim, extra]] = [
        await newPlayer(),
        await newPlayer(),
        await victimFor(mode),
      ] as const;
      const start = scenarioStart();
      await seed(start, [
        hit('wound', 0, b, victim, 'BP_M4', extra),
        hit('damage', 60, a, victim, 'BP_Glock17', extra),
        hit('death', 80, a, victim, PAWN, extra),
      ]);
      await seedBarrier('a matches row that starts', start, 30);

      await apply();

      expect((await deaths(start))[0]?.weapon).toBe('BP_Glock17');
    });
  });
});

describeIfDb('backfillBleedOutWeapons: rows without a victim id (#184)', () => {
  it('credits the latest hit even when it was stored without a victim id', async () => {
    const [a, v] = [await newPlayer(), await newPlayer()] as [string, string];
    const start = scenarioStart();
    await seed(start, [
      hit('damage', 0, a, v, 'BP_Glock17'),
      hit('wound', 5, a, null, 'BP_AK74M'),
      hit('death', 20, a, v, PAWN),
    ]);

    await apply();

    expect((await deaths(start))[0]?.weapon).toBe('BP_AK74M');
  });

  it('does not credit damage dealt after a downing wound stored without a victim id', async () => {
    const [a, b, v] = [await newPlayer(), await newPlayer(), await newPlayer()] as [
      string,
      string,
      string,
    ];
    const start = scenarioStart();
    await seed(start, [
      hit('wound', 0, b, null, 'BP_M4'),
      hit('damage', 3, a, v, 'BP_Glock17'),
      hit('death', 20, a, v, PAWN),
    ]);

    const report = await apply();

    expect((await deaths(start))[0]?.weapon).toBe(PAWN);
    expect(report.rowsChanged).toBe(0);
  });

  it('does not credit a hit from before a revive stored without a victim id', async () => {
    const [a, b, v] = [await newPlayer(), await newPlayer(), await newPlayer()] as [
      string,
      string,
      string,
    ];
    const start = scenarioStart();
    await seed(start, [
      hit('wound', 0, a, v, 'BP_AK74M'),
      hit('revive', 5, b, null, null),
      hit('death', 60, a, v, PAWN),
    ]);

    const report = await apply();

    expect((await deaths(start))[0]?.weapon).toBe(PAWN);
    expect(report.rowsChanged).toBe(0);
  });

  it('reads the rows of combat_events alone for a death that has no events row', async () => {
    const [a, v] = [await newPlayer(), await newPlayer()] as [string, string];
    const start = scenarioStart();
    await seed(start, [
      hit('wound', 0, a, v, 'BP_AK74M', { withoutEvent: true }),
      hit('death', 20, a, v, PAWN, { withoutEvent: true }),
    ]);

    const report = await apply();

    expect((await deaths(start))[0]?.weapon).toBe('BP_AK74M');
    expect(report.months.at(-1)?.resolvedById).toBeGreaterThanOrEqual(1);
  });
});

describeIfDb('backfillBleedOutWeapons: operation (#184)', () => {
  async function seedResolvable(): Promise<string> {
    const [a, v] = [await newPlayer(), await newPlayer()] as [string, string];
    const start = scenarioStart();
    await seed(start, [hit('wound', 0, a, v, 'BP_AK74M'), hit('death', 20, a, v, PAWN)]);
    return start;
  }

  it('changes nothing in a dry run and reports what an apply would do', async () => {
    const start = await seedResolvable();

    const dry = await backfillBleedOutWeapons(sql);

    expect(dry.applied).toBe(false);
    expect(dry.rowsChanged).toBeGreaterThanOrEqual(1);
    expect(
      dry.months.reduce((sum, month) => sum + month.resolvedById + month.resolvedByName, 0),
    ).toBeGreaterThanOrEqual(1);
    expect((await deaths(start))[0]?.weapon).toBe(PAWN);
    const applied = await apply();
    expect(applied.rowsChanged).toBe(dry.rowsChanged);
  });

  it('never updates combat_events in a dry run', async () => {
    const start = await seedResolvable();
    await sql.unsafe(`
      CREATE FUNCTION forbid_combat_update() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'combat_events updated'; END $$`);
    await sql.unsafe(`
      CREATE TRIGGER forbid_combat_update BEFORE UPDATE ON combat_events
      FOR EACH ROW EXECUTE FUNCTION forbid_combat_update()`);
    try {
      const dry = await backfillBleedOutWeapons(sql);

      expect(dry.rowsChanged).toBeGreaterThanOrEqual(1);
      await expect(apply()).rejects.toThrow('combat_events updated');
    } finally {
      await sql.unsafe('DROP TRIGGER forbid_combat_update ON combat_events');
      await sql.unsafe('DROP FUNCTION forbid_combat_update()');
    }
    expect((await deaths(start))[0]?.weapon).toBe(PAWN);
    await apply();
  });

  it('is idempotent: a second run finds nothing left to change', async () => {
    const start = await seedResolvable();

    const first = await apply();
    const second = await apply();

    expect(first.rowsChanged).toBeGreaterThanOrEqual(1);
    expect(second.rowsChanged).toBe(0);
    expect((await deaths(start))[0]?.weapon).toBe('BP_AK74M');
  });

  it('records every changed row in the dump before it commits, and the dump restores them', async () => {
    const start = await seedResolvable();
    const dumped: string[] = [];

    await backfillBleedOutWeapons(sql, {
      apply: true,
      writeDump: async (lines) => {
        dumped.push(...lines);
        const [stillPawn] = await sql<{ weapon: string }[]>`
          SELECT weapon FROM combat_events WHERE event_type = 'death'
            AND occurred_at = ${new Date(Date.parse(start) + 20_000).toISOString()}`;
        expect(stillPawn?.weapon).toBe(PAWN);
      },
    });

    const ours = dumped.filter((line) =>
      line.includes(
        new Date(Date.parse(start) + 20_000).toISOString().replace('.000Z', '.000000Z'),
      ),
    );
    expect(ours).toHaveLength(1);
    const [id, occurredAt, oldWeapon, newWeapon] = (ours[0] ?? '').split(',');
    expect([oldWeapon, newWeapon]).toEqual([PAWN, 'BP_AK74M']);
    await sql`UPDATE combat_events SET weapon = ${oldWeapon ?? ''}
              WHERE id = ${id ?? ''} AND occurred_at = ${occurredAt ?? ''}`;
    expect((await deaths(start))[0]?.weapon).toBe(PAWN);
    await apply();
  });

  it('rolls the month back when the dump cannot be written', async () => {
    const start = await seedResolvable();

    await expect(
      backfillBleedOutWeapons(sql, {
        apply: true,
        writeDump: async () => {
          throw new Error('disk full');
        },
      }),
    ).rejects.toThrow('disk full');

    expect((await deaths(start))[0]?.weapon).toBe(PAWN);
    await apply();
  });

  it('refuses to apply without a dump writer', async () => {
    await expect(backfillBleedOutWeapons(sql, { apply: true })).rejects.toThrow(/writeDump/);
  });

  it('refuses a malformed month', async () => {
    await expect(backfillBleedOutWeapons(sql, { fromMonth: '2026-13' })).rejects.toThrow(/YYYY-MM/);
  });

  it('limits the run to the requested months', async () => {
    const start = await seedResolvable();
    const month = start.slice(0, 7);
    const other = month === '2026-07' ? '2026-08' : '2026-07';

    const outside = await apply({ fromMonth: other, toMonth: other });
    expect((await deaths(start))[0]?.weapon).toBe(PAWN);
    expect(outside.months.every((row) => row.month.startsWith(other))).toBe(true);

    await apply({ fromMonth: month, toMonth: month });
    expect((await deaths(start))[0]?.weapon).toBe('BP_AK74M');
  });
});
