import postgres from 'postgres';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import {
  ensureMonthlyPartitions,
  MONTHS_AHEAD,
  runPartitionTick,
} from '../../src/event-partition/index.js';

/**
 * `events` and `player_sessions` used to have no DEFAULT partition: with the
 * worker down for longer than its horizon, every insert dated past the last
 * monthly partition failed with `no partition of relation … found for row`.
 * Migration 0143 gives both a DEFAULT partition; the worker moves a month's
 * parked rows into the partition it creates, looks MONTHS_AHEAD months ahead
 * and gives up quickly instead of stalling readers when it cannot get a lock.
 */

const DATABASE_URL = process.env.DATABASE_URL;

const PLAYER_STEAM_ID = '76561190000060700';
const SERVER_SLUG = 'event-partition-horizon';
const FAR_FUTURE = '2099-06-15T12:00:00Z';
const PROBE_KIND = 'horizon.probe';

let sql: ReturnType<typeof postgres>;
let playerId: string;
let serverId: string;

interface HorizonTable {
  name: 'events' | 'player_sessions';
  insertAt: (at: Date | string) => Promise<void>;
  column: string;
}

const TABLES: HorizonTable[] = [
  {
    name: 'events',
    column: 'occurred_at',
    insertAt: async (at) => {
      await sql`
        INSERT INTO events (event_id, occurred_at, kind, payload)
        VALUES (gen_random_uuid(), ${at}, ${PROBE_KIND}, '{}'::jsonb)`;
    },
  },
  {
    name: 'player_sessions',
    column: 'connected_at',
    insertAt: async (at) => {
      await sql`
        INSERT INTO player_sessions (player_id, server_id, connected_at)
        VALUES (${playerId}, ${serverId}, ${at})`;
    },
  },
];

function monthStart(offsetMonths: number): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offsetMonths, 1));
}

function partitionName(table: string, date: Date): string {
  return `${table}_${date.getUTCFullYear()}_${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

async function partitionOf(table: string, column: string, at: Date | string): Promise<string> {
  const [row] = await sql.unsafe<{ part: string }[]>(
    `SELECT tableoid::regclass::text AS part FROM ${table} WHERE ${column} = $1`,
    [at instanceof Date ? at.toISOString() : at],
  );
  return row?.part ?? 'none';
}

async function tick(): Promise<void> {
  await runPartitionTick({ sql, diag: { emit: vi.fn(async () => undefined) } });
}

async function removeProbeRows(): Promise<void> {
  await sql`DELETE FROM events WHERE kind = ${PROBE_KIND}`;
  await sql`DELETE FROM player_sessions WHERE player_id = ${playerId}`;
}

beforeAll(async () => {
  if (!DATABASE_URL) return;
  sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
  const [player] = await sql<{ id: string }[]>`
    INSERT INTO players (steam_id64, canonical_name, canonical_name_normalized)
    VALUES (${PLAYER_STEAM_ID}, 'Horizon', 'horizon')
    ON CONFLICT (steam_id64) DO UPDATE SET canonical_name = EXCLUDED.canonical_name
    RETURNING id`;
  const [server] = await sql<{ id: string }[]>`
    INSERT INTO servers (id, display_name, slug)
    VALUES (gen_random_uuid(), 'Horizon', ${SERVER_SLUG})
    RETURNING id`;
  playerId = player?.id as string;
  serverId = server?.id as string;
});

afterAll(async () => {
  if (!sql) return;
  await removeProbeRows();
  await sql`DELETE FROM servers WHERE slug = ${SERVER_SLUG}`;
  await sql`DELETE FROM players WHERE steam_id64 = ${PLAYER_STEAM_ID}`;
  await sql.end();
});

describeIfDb('partition horizon of events and player_sessions', () => {
  it('looks three months ahead', () => {
    expect(MONTHS_AHEAD).toBe(3);
  });

  for (const table of TABLES) {
    it(`${table.name}: creates the current month and ${MONTHS_AHEAD} months ahead`, async () => {
      for (let offset = 0; offset <= MONTHS_AHEAD; offset += 1) {
        await sql.unsafe(`DROP TABLE IF EXISTS ${partitionName(table.name, monthStart(offset))}`);
      }

      await tick();

      for (let offset = 0; offset <= MONTHS_AHEAD; offset += 1) {
        const name = partitionName(table.name, monthStart(offset));
        const [bound] = await sql<{ bound: string }[]>`
          SELECT pg_get_expr(p.relpartbound, p.oid) AS bound
          FROM pg_inherits
          JOIN pg_class p  ON p.oid = inhrelid
          JOIN pg_class pp ON pp.oid = inhparent
          WHERE pp.relname = ${table.name} AND p.relname = ${name}`;
        expect(bound?.bound, name).toBe(
          `FOR VALUES FROM ('${monthStart(offset).toISOString().slice(0, 10)} 00:00:00+00') ` +
            `TO ('${monthStart(offset + 1)
              .toISOString()
              .slice(0, 10)} 00:00:00+00')`,
        );
      }
    });

    it(`${table.name}: accepts a row past every partition and moves it when its month is created`, async () => {
      const month = monthStart(MONTHS_AHEAD);
      const monthName = partitionName(table.name, month);
      await sql.unsafe(`DROP TABLE IF EXISTS ${monthName}`);
      const inMonth = new Date(month.getTime() + 3 * 86_400_000);

      await table.insertAt(FAR_FUTURE);
      await table.insertAt(inMonth);

      expect(await partitionOf(table.name, table.column, FAR_FUTURE)).toBe(`${table.name}_default`);
      expect(await partitionOf(table.name, table.column, inMonth)).toBe(`${table.name}_default`);

      await tick();

      expect(await partitionOf(table.name, table.column, inMonth)).toBe(monthName);
      // Past the horizon the row stays where it is parked, still queryable.
      expect(await partitionOf(table.name, table.column, FAR_FUTURE)).toBe(`${table.name}_default`);
      await removeProbeRows();
    });
  }

  it('never drops events_default as a stale events partition', async () => {
    await tick();
    await tick();

    const [row] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_class WHERE relname = 'events_default'`;
    expect(row?.n).toBe(1);
  });

  it(
    'gives up on a held DEFAULT partition lock instead of stalling, and succeeds once it is free',
    { timeout: 60_000 },
    async () => {
      if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
      const reader = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
      const month = monthStart(MONTHS_AHEAD);
      await sql.unsafe(`DROP TABLE IF EXISTS ${partitionName('events', month)}`);
      try {
        let release: () => void = () => undefined;
        const released = new Promise<void>((resolve) => {
          release = resolve;
        });
        let holding: Promise<unknown> = Promise.resolve();
        const locked = new Promise<void>((resolve) => {
          holding = reader.begin(async (tx) => {
            await tx.unsafe('SELECT count(*) FROM events_default');
            resolve();
            await released;
          });
        });
        await locked;

        const startedAt = Date.now();
        await expect(ensureMonthlyPartitions(sql)).rejects.toThrow(/lock timeout/);
        expect(Date.now() - startedAt).toBeLessThan(45_000);

        release();
        await holding;
        await ensureMonthlyPartitions(sql);
        const [created] = await sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_class WHERE relname = ${partitionName('events', month)}`;
        expect(created?.n).toBe(1);
      } finally {
        await reader.end({ timeout: 5 });
      }
    },
  );
});
