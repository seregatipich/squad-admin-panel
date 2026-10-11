import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import type { DatabaseClient } from '../src/client.js';
import { recomputeDailyPresence, utcDayKey } from '../src/presence/daily.js';
import { splitOpenSessionsAtSeedingTransition } from '../src/presence/sessions.js';
import * as schema from '../src/schema/index.js';
import { defined } from './helpers/defined.js';
import { describeIfDb } from './helpers/describe-if.js';

const DATABASE_URL = process.env.DATABASE_URL;

const PLAYER_A = '000000a1-0000-4000-8000-000000000000';
const PLAYER_B = '000000b2-0000-4000-8000-000000000000';
const SERVER_1 = '00000011-0000-4000-8000-000000000000';
const SERVER_2 = '00000022-0000-4000-8000-000000000000';

const NOW = new Date('2026-07-10T00:00:00.000Z');

let sql: ReturnType<typeof postgres>;
let db: DatabaseClient;

interface SeedSession {
  playerId: string;
  serverId: string;
  connectedAt: string;
  disconnectedAt?: string;
  mode?: string;
}

async function seedSession(session: SeedSession) {
  const disconnectedAt = session.disconnectedAt ?? null;
  await sql`
    INSERT INTO player_sessions
      (player_id, server_id, connected_at, disconnected_at, duration_seconds, closed_reason, mode)
    VALUES (
      ${session.playerId},
      ${session.serverId},
      ${session.connectedAt}::timestamptz,
      ${disconnectedAt}::timestamptz,
      CASE WHEN ${disconnectedAt}::timestamptz IS NULL THEN NULL
           ELSE GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (${disconnectedAt}::timestamptz - ${session.connectedAt}::timestamptz))))::int END,
      CASE WHEN ${disconnectedAt}::timestamptz IS NULL THEN NULL ELSE 'disconnect' END,
      ${session.mode ?? 'online'}
    )
  `;
}

/** Rebuilds every day from the earliest session to `now` through the production recompute. */
async function recomputeDailyPresenceForAllSessions(
  client: postgres.Sql,
  now: Date,
): Promise<number> {
  const [range] = await client<{ min_at: Date | null; max_at: Date | null }[]>`
    SELECT MIN(connected_at) AS min_at,
           MAX(COALESCE(disconnected_at, ${now.toISOString()}::timestamptz)) AS max_at
    FROM player_sessions
  `;
  if (!range?.min_at || !range?.max_at) return 0;
  return recomputeDailyPresence(client, {
    fromDay: utcDayKey(new Date(range.min_at)),
    toDay: utcDayKey(new Date(range.max_at)),
    now,
  });
}

async function dailyRows() {
  return sql<
    {
      player_id: string;
      server_id: string;
      day: string;
      online_seconds: number;
      boost_seconds: number;
      queue_seconds: number;
      seed_seconds: number;
      session_count: number;
    }[]
  >`
    SELECT player_id, server_id, day::text AS day,
           online_seconds, boost_seconds, queue_seconds, seed_seconds, session_count
    FROM player_daily_presence
    ORDER BY player_id, day, server_id
  `;
}

async function sumDaily(): Promise<number> {
  const row = defined(
    (
      await sql<{ total: number | null }[]>`
    SELECT COALESCE(SUM(online_seconds + boost_seconds + queue_seconds + seed_seconds), 0)::bigint AS total
    FROM player_daily_presence
  `
    )[0],
  );
  return Number(row.total ?? 0);
}

async function sumSessions(): Promise<number> {
  const row = defined(
    (
      await sql<{ total: number | null }[]>`
    SELECT COALESCE(SUM(duration_seconds), 0)::bigint AS total
    FROM player_sessions
    WHERE duration_seconds IS NOT NULL
  `
    )[0],
  );
  return Number(row.total ?? 0);
}

beforeAll(async () => {
  if (!DATABASE_URL) return;
  sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
  db = drizzle(sql, { schema }) as DatabaseClient;
  for (const [id, name] of [
    [PLAYER_A, 'Alpha'],
    [PLAYER_B, 'Bravo'],
  ] as const) {
    await sql`
      INSERT INTO players (id, canonical_name, canonical_name_normalized)
      VALUES (${id}, ${name}, ${name.toLowerCase()})
      ON CONFLICT (id) DO NOTHING
    `;
  }
  for (const [id, slug] of [
    [SERVER_1, 'srv-1'],
    [SERVER_2, 'srv-2'],
  ] as const) {
    await sql`
      INSERT INTO servers (id, display_name, slug)
      VALUES (${id}, ${slug}, ${slug})
      ON CONFLICT (id) DO NOTHING
    `;
  }
});

afterAll(async () => {
  if (!sql) return;
  await sql`TRUNCATE player_daily_presence`;
  await sql`TRUNCATE player_sessions`;
  await sql`DELETE FROM servers WHERE id = ANY(${[SERVER_1, SERVER_2]})`;
  await sql`DELETE FROM players WHERE id = ANY(${[PLAYER_A, PLAYER_B]})`;
  await sql.end({ timeout: 5 });
});

beforeEach(async () => {
  if (!sql) return;
  await sql`TRUNCATE player_daily_presence`;
  await sql`TRUNCATE player_sessions`;
  await sql`UPDATE players SET total_time_played_seconds = 0`;
});

describeIfDb('player_daily_presence table shape', () => {
  it('has the composite (player_id, day, server_id) primary key', async () => {
    const pk = defined(
      (
        await sql<{ cols: string }[]>`
      SELECT string_agg(a.attname, ',' ORDER BY array_position(i.indkey, a.attnum)) AS cols
      FROM pg_index i
      JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
      WHERE i.indrelid = 'player_daily_presence'::regclass AND i.indisprimary
    `
      )[0],
    );
    expect(pk.cols).toBe('player_id,day,server_id');
  });

  it('rejects negative aggregate seconds via the check constraint', async () => {
    await expect(
      sql`INSERT INTO player_daily_presence (player_id, day, server_id, online_seconds)
          VALUES (${PLAYER_A}, '2026-07-05', ${SERVER_1}, -1)`,
    ).rejects.toThrow(/player_daily_presence_seconds_chk/);
  });
});

describeIfDb('recomputeDailyPresence cross-midnight splitting', () => {
  it('gives a 23:00-01:00 session ~1h to each of the two days', async () => {
    await seedSession({
      playerId: PLAYER_A,
      serverId: SERVER_1,
      connectedAt: '2026-07-04T23:00:00.000Z',
      disconnectedAt: '2026-07-05T01:00:00.000Z',
    });

    await recomputeDailyPresence(sql, { fromDay: '2026-07-04', toDay: '2026-07-05', now: NOW });

    const rows = await dailyRows();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      day: '2026-07-04',
      online_seconds: 3600,
      session_count: 1,
    });
    expect(rows[1]).toMatchObject({
      day: '2026-07-05',
      online_seconds: 3600,
      session_count: 1,
    });
  });

  it('buckets boost and queue sessions into their own columns', async () => {
    await seedSession({
      playerId: PLAYER_A,
      serverId: SERVER_1,
      connectedAt: '2026-07-05T08:00:00.000Z',
      disconnectedAt: '2026-07-05T09:00:00.000Z',
      mode: 'boost',
    });
    await seedSession({
      playerId: PLAYER_A,
      serverId: SERVER_1,
      connectedAt: '2026-07-05T10:00:00.000Z',
      disconnectedAt: '2026-07-05T10:30:00.000Z',
      mode: 'queue',
    });

    await recomputeDailyPresence(sql, { fromDay: '2026-07-05', toDay: '2026-07-05', now: NOW });

    const [row] = await dailyRows();
    expect(row).toMatchObject({
      day: '2026-07-05',
      online_seconds: 0,
      boost_seconds: 3600,
      queue_seconds: 1800,
      session_count: 2,
    });
  });

  it('splits sessions at seeding boundaries and aggregates only the seed interval', async () => {
    await seedSession({
      playerId: PLAYER_A,
      serverId: SERVER_1,
      connectedAt: '2026-07-05T09:00:00.000Z',
    });

    await splitOpenSessionsAtSeedingTransition(db, {
      serverId: SERVER_1,
      occurredAt: new Date('2026-07-05T10:00:00.000Z'),
      kind: 'server.seeding_started',
    });
    await splitOpenSessionsAtSeedingTransition(db, {
      serverId: SERVER_1,
      occurredAt: new Date('2026-07-05T10:30:00.000Z'),
      kind: 'server.seeding_ended',
    });
    await sql`
      UPDATE player_sessions
      SET disconnected_at = '2026-07-05T11:00:00.000Z'::timestamptz,
          duration_seconds = 1800,
          closed_reason = 'disconnect'
      WHERE server_id = ${SERVER_1} AND disconnected_at IS NULL
    `;

    const intervals = await sql<
      { mode: string; connected_at: Date; disconnected_at: Date | null; duration_seconds: number }[]
    >`
      SELECT mode, connected_at, disconnected_at, duration_seconds
      FROM player_sessions
      WHERE player_id = ${PLAYER_A} AND server_id = ${SERVER_1}
      ORDER BY connected_at
    `;
    expect(
      intervals.map((row) => ({
        mode: row.mode,
        connectedAt: new Date(row.connected_at).toISOString(),
        disconnectedAt: row.disconnected_at
          ? new Date(row.disconnected_at).toISOString()
          : undefined,
        durationSeconds: row.duration_seconds,
      })),
    ).toEqual([
      {
        mode: 'online',
        connectedAt: '2026-07-05T09:00:00.000Z',
        disconnectedAt: '2026-07-05T10:00:00.000Z',
        durationSeconds: 3600,
      },
      {
        mode: 'seed',
        connectedAt: '2026-07-05T10:00:00.000Z',
        disconnectedAt: '2026-07-05T10:30:00.000Z',
        durationSeconds: 1800,
      },
      {
        mode: 'online',
        connectedAt: '2026-07-05T10:30:00.000Z',
        disconnectedAt: '2026-07-05T11:00:00.000Z',
        durationSeconds: 1800,
      },
    ]);

    await recomputeDailyPresence(sql, {
      fromDay: '2026-07-05',
      toDay: '2026-07-05',
      now: NOW,
    });

    const [presence] = await dailyRows();
    expect(presence).toMatchObject({
      online_seconds: 5400,
      seed_seconds: 1800,
      session_count: 3,
    });
  });

  it('keeps different servers on separate rows for the same player/day', async () => {
    await seedSession({
      playerId: PLAYER_A,
      serverId: SERVER_1,
      connectedAt: '2026-07-05T08:00:00.000Z',
      disconnectedAt: '2026-07-05T09:00:00.000Z',
    });
    await seedSession({
      playerId: PLAYER_A,
      serverId: SERVER_2,
      connectedAt: '2026-07-05T08:00:00.000Z',
      disconnectedAt: '2026-07-05T08:30:00.000Z',
    });

    await recomputeDailyPresence(sql, { fromDay: '2026-07-05', toDay: '2026-07-05', now: NOW });

    const rows = await dailyRows();
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => [r.server_id, r.online_seconds])).toEqual([
      [SERVER_1, 3600],
      [SERVER_2, 1800],
    ]);
  });

  it('counts an open session up to now on the current day', async () => {
    await seedSession({
      playerId: PLAYER_A,
      serverId: SERVER_1,
      connectedAt: '2026-07-09T23:00:00.000Z',
    });

    await recomputeDailyPresence(sql, { fromDay: '2026-07-09', toDay: '2026-07-10', now: NOW });

    const rows = await dailyRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ day: '2026-07-09', online_seconds: 3600 });
  });
});

describeIfDb('recomputeDailyPresence reconciliation and idempotency', () => {
  const scenario = async () => {
    await seedSession({
      playerId: PLAYER_A,
      serverId: SERVER_1,
      connectedAt: '2026-07-04T22:00:00.000Z',
      disconnectedAt: '2026-07-06T02:00:00.000Z',
    });
    await seedSession({
      playerId: PLAYER_B,
      serverId: SERVER_1,
      connectedAt: '2026-07-05T12:00:00.000Z',
      disconnectedAt: '2026-07-05T13:37:11.000Z',
      mode: 'boost',
    });
    await seedSession({
      playerId: PLAYER_B,
      serverId: SERVER_2,
      connectedAt: '2026-07-05T23:59:59.500Z',
      disconnectedAt: '2026-07-06T00:00:03.500Z',
    });
  };

  it('reconciles SUM(aggregates) with SUM(sessions)', async () => {
    await scenario();
    await recomputeDailyPresenceForAllSessions(sql, NOW);
    expect(await sumDaily()).toBe(await sumSessions());
  });

  it('is idempotent: running twice yields identical rows', async () => {
    await scenario();
    await recomputeDailyPresenceForAllSessions(sql, NOW);
    const first = await dailyRows();
    await recomputeDailyPresenceForAllSessions(sql, NOW);
    const second = await dailyRows();
    expect(second).toEqual(first);
  });

  it('re-running a narrower window does not double count or drop rows', async () => {
    await scenario();
    await recomputeDailyPresenceForAllSessions(sql, NOW);
    const baseline = await dailyRows();

    await recomputeDailyPresence(sql, { fromDay: '2026-07-05', toDay: '2026-07-05', now: NOW });
    const afterPartial = await dailyRows();

    expect(afterPartial).toEqual(baseline);
    expect(await sumDaily()).toBe(await sumSessions());
  });
});

describeIfDb('recomputeDailyPresence rewrites only what changed', () => {
  const rowVersions = async () =>
    sql<{ day: string; xmin: string; online_seconds: number }[]>`
      SELECT day::text AS day, xmin::text AS xmin, online_seconds
      FROM player_daily_presence ORDER BY day
    `;

  it('leaves unchanged rows untouched, updates changed ones and deletes vanished ones', async () => {
    await seedSession({
      playerId: PLAYER_A,
      serverId: SERVER_1,
      connectedAt: '2026-07-04T10:00:00.000Z',
      disconnectedAt: '2026-07-04T11:00:00.000Z',
    });
    await seedSession({
      playerId: PLAYER_A,
      serverId: SERVER_1,
      connectedAt: '2026-07-05T10:00:00.000Z',
      disconnectedAt: '2026-07-05T11:00:00.000Z',
    });
    const window = { fromDay: '2026-07-04', toDay: '2026-07-05', now: NOW };
    await recomputeDailyPresence(sql, window);
    const first = await rowVersions();
    expect(first).toHaveLength(2);

    // Nothing changed: no row may be rewritten (a delete + insert gives a new xmin).
    await recomputeDailyPresence(sql, window);
    expect(await rowVersions()).toEqual(first);

    // One day changes: only that row is rewritten.
    await sql`
      UPDATE player_sessions SET disconnected_at = '2026-07-05T12:00:00.000Z', duration_seconds = 7200
      WHERE connected_at = '2026-07-05T10:00:00.000Z'
    `;
    await recomputeDailyPresence(sql, window);
    const changed = await rowVersions();
    expect(changed[0]).toEqual(first[0]);
    expect(changed[1]?.xmin).not.toBe(first[1]?.xmin);
    expect(changed[1]?.online_seconds).toBe(7200);

    // A day the sessions no longer produce is removed.
    await sql`DELETE FROM player_sessions WHERE connected_at = '2026-07-04T10:00:00.000Z'`;
    expect(await recomputeDailyPresence(sql, window)).toBe(1);
    expect((await rowVersions()).map((row) => row.day)).toEqual(['2026-07-05']);
  });
});

describeIfDb('recomputeDailyPresence with a session that connected long before the window', () => {
  it('keeps the window seconds of a multi-day session once it is closed', async () => {
    await seedSession({
      playerId: PLAYER_A,
      serverId: SERVER_1,
      connectedAt: '2026-07-03T00:00:00.000Z',
    });
    await recomputeDailyPresence(sql, { fromDay: '2026-07-09', toDay: '2026-07-10', now: NOW });
    const whileOpen = await dailyRows();
    expect(whileOpen).toEqual([
      expect.objectContaining({ player_id: PLAYER_A, day: '2026-07-09', online_seconds: 86_400 }),
    ]);

    // The RCON worker closes a session left open across an outage at its
    // first poll after reconnecting, days after it connected.
    await sql`
      UPDATE player_sessions
      SET disconnected_at = ${NOW.toISOString()}::timestamptz,
          duration_seconds = 7 * 86400,
          closed_reason = 'disconnect'
      WHERE player_id = ${PLAYER_A}
    `;
    await recomputeDailyPresence(sql, { fromDay: '2026-07-09', toDay: '2026-07-10', now: NOW });

    expect(await dailyRows()).toEqual(whileOpen);
    const [player] = await sql<{ total: number }[]>`
      SELECT total_time_played_seconds AS total FROM players WHERE id = ${PLAYER_A}
    `;
    expect(Number(player?.total)).toBe(7 * 86_400);
  });
});

describeIfDb('total_time_played_seconds sync', () => {
  it('sets each player total to the sum of their closed session durations', async () => {
    await seedSession({
      playerId: PLAYER_A,
      serverId: SERVER_1,
      connectedAt: '2026-07-04T23:00:00.000Z',
      disconnectedAt: '2026-07-05T01:00:00.000Z',
    });
    await seedSession({
      playerId: PLAYER_A,
      serverId: SERVER_1,
      connectedAt: '2026-07-05T10:00:00.000Z',
      disconnectedAt: '2026-07-05T10:30:00.000Z',
    });
    await seedSession({
      playerId: PLAYER_B,
      serverId: SERVER_1,
      connectedAt: '2026-07-05T12:00:00.000Z',
      disconnectedAt: '2026-07-05T13:00:00.000Z',
    });

    await recomputeDailyPresenceForAllSessions(sql, NOW);

    const totals = await sql<{ id: string; total_time_played_seconds: number }[]>`
      SELECT id, total_time_played_seconds FROM players WHERE id = ANY(${[PLAYER_A, PLAYER_B]})
      ORDER BY id
    `;
    const byId = new Map(totals.map((t) => [t.id, Number(t.total_time_played_seconds)]));
    expect(byId.get(PLAYER_A)).toBe(7200 + 1800);
    expect(byId.get(PLAYER_B)).toBe(3600);
  });

  it('does not increment on repeated recompute (idempotent totals)', async () => {
    await seedSession({
      playerId: PLAYER_A,
      serverId: SERVER_1,
      connectedAt: '2026-07-05T10:00:00.000Z',
      disconnectedAt: '2026-07-05T11:00:00.000Z',
    });

    await recomputeDailyPresenceForAllSessions(sql, NOW);
    await recomputeDailyPresenceForAllSessions(sql, NOW);

    const row = defined(
      (
        await sql<{ total_time_played_seconds: number }[]>`
      SELECT total_time_played_seconds FROM players WHERE id = ${PLAYER_A}
    `
      )[0],
    );
    expect(Number(row.total_time_played_seconds)).toBe(3600);
  });
});
