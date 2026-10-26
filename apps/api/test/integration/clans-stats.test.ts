import { bucketSessionsByLocalHour, recomputeLeaderboardPeriod } from '@squad/db';
import {
  clanMembers,
  clans,
  playerDailyPresence,
  playerSessions,
  playerStatPeriods,
  players,
  servers,
} from '@squad/db/schema';
import { eq, sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { invalidateAllPermissionCaches } from '../../src/lib/rbac.js';
import { createSession } from '../../src/lib/sessions.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness, loginAsOwner } from './harness.js';

const OWNER_STEAM = testSteamId(873001);
const NO_PANEL_STEAM = testSteamId(873099);

let h: IntegrationHarness;
let clanId: string;
let emptyClanId: string;
let serverAId: string;
let serverBId: string;
let memberOne: string;
let memberTwo: string;
let memberThree: string;
let stranger: string;

const WINDOW_FROM = '2026-06-01';
const WINDOW_TO = '2026-06-07';
const BEFORE_WINDOW = '2026-05-25';

async function seedPlayer(name: string, steamSeed: number): Promise<string> {
  const [row] = await h.db
    .insert(players)
    .values({
      steamId64: testSteamId(steamSeed),
      canonicalName: name,
      canonicalNameNormalized: name.toLowerCase(),
    })
    .returning({ id: players.id });
  if (!row) throw new Error(`failed to seed player ${name}`);
  return row.id;
}

async function seedServer(name: string): Promise<string> {
  const id = uuidv7();
  await h.db.insert(servers).values({
    id,
    displayName: name,
    slug: `${name.toLowerCase().replace(/[^a-z0-9]/g, '-')}-${id}`,
  });
  return id;
}

async function seedPresence(opts: {
  playerId: string;
  serverId: string;
  day: string;
  online: number;
  boost?: number;
}): Promise<void> {
  await h.db.insert(playerDailyPresence).values({
    playerId: opts.playerId,
    serverId: opts.serverId,
    day: opts.day,
    onlineSeconds: opts.online,
    boostSeconds: opts.boost ?? 0,
  });
}

async function seedStatPeriod(opts: {
  playerId: string;
  serverId: string | null;
  periodStart: string;
  kills: number;
  deaths: number;
  revives?: number;
}): Promise<void> {
  await h.db.insert(playerStatPeriods).values({
    playerId: opts.playerId,
    serverId: opts.serverId,
    periodType: 'day',
    periodStart: opts.periodStart,
    kills: opts.kills,
    deaths: opts.deaths,
    revives: opts.revives ?? 0,
  });
}

async function loginAsSteam(steamId64: bigint): Promise<string> {
  const [row] = await h.db
    .select({ id: players.id })
    .from(players)
    .where(eq(players.steamId64, steamId64))
    .limit(1);
  if (!row) throw new Error(`No player for steamId64=${steamId64}`);
  invalidateAllPermissionCaches();
  const { token } = await createSession(h.db, h.redis, {
    playerId: row.id,
    ip: null,
    userAgent: 'clans-stats-test',
    ttlMs: 21_600_000,
  });
  return `__Host-sid=${token}`;
}

beforeAll(async () => {
  h = await buildIntegrationApp({ seedOwner: { steamId64: OWNER_STEAM } });

  serverAId = await seedServer('Статистика А');
  serverBId = await seedServer('Статистика Б');

  memberOne = await seedPlayer('Статист 1', 873002);
  memberTwo = await seedPlayer('Статист 2', 873003);
  memberThree = await seedPlayer('Статист 3', 873004);
  stranger = await seedPlayer('Статист Чужой', 873005);
  await h.db.insert(players).values({
    steamId64: NO_PANEL_STEAM,
    canonicalName: 'Статист Без доступа',
    canonicalNameNormalized: 'статист без доступа',
  });

  clanId = uuidv7();
  await h.db.insert(clans).values({ id: clanId, name: 'Клан статистики', tags: ['STC'] });
  await h.db.insert(clanMembers).values([
    { clanId, playerId: memberOne, memberRole: 'leader', hasPriority: true },
    { clanId, playerId: memberTwo, memberRole: 'deputy', hasPriority: false },
    { clanId, playerId: memberThree, memberRole: 'member', hasPriority: false },
  ]);

  emptyClanId = uuidv7();
  await h.db.insert(clans).values({ id: emptyClanId, name: 'Клан без данных', tags: ['EMP'] });
  await h.db
    .insert(clanMembers)
    .values([
      { clanId: emptyClanId, playerId: stranger, memberRole: 'leader', hasPriority: false },
    ]);

  // Presence within the window, spread across two servers and two members.
  await seedPresence({
    playerId: memberOne,
    serverId: serverAId,
    day: WINDOW_FROM,
    online: 1000,
    boost: 100,
  });
  await seedPresence({
    playerId: memberOne,
    serverId: serverAId,
    day: '2026-06-02',
    online: 2000,
    boost: 50,
  });
  await seedPresence({
    playerId: memberTwo,
    serverId: serverBId,
    day: WINDOW_FROM,
    online: 500,
  });
  await seedPresence({
    playerId: memberThree,
    serverId: serverAId,
    day: '2026-06-03',
    online: 300,
  });
  // Outside the requested window — must not affect totals/chart.
  await seedPresence({
    playerId: memberOne,
    serverId: serverAId,
    day: BEFORE_WINDOW,
    online: 9999,
  });
  // Stranger presence must not leak into the clan's roster-scoped totals.
  await seedPresence({
    playerId: stranger,
    serverId: serverAId,
    day: WINDOW_FROM,
    online: 7777,
  });

  // Combat: only server_id IS NULL rollup rows should be summed (avoids double counting
  // the per-server breakdown rows that recomputeLeaderboardPeriod also writes).
  await seedStatPeriod({
    playerId: memberOne,
    serverId: null,
    periodStart: WINDOW_FROM,
    kills: 10,
    deaths: 2,
    revives: 1,
  });
  await seedStatPeriod({
    playerId: memberOne,
    serverId: null,
    periodStart: '2026-06-02',
    kills: 5,
    deaths: 3,
  });
  await seedStatPeriod({
    playerId: memberOne,
    serverId: serverAId,
    periodStart: WINDOW_FROM,
    kills: 100,
    deaths: 100,
  });
  await seedStatPeriod({
    playerId: memberTwo,
    serverId: null,
    periodStart: WINDOW_FROM,
    kills: 8,
    deaths: 4,
    revives: 2,
  });
  // Outside the window — must not affect totals.
  await seedStatPeriod({
    playerId: memberOne,
    serverId: null,
    periodStart: BEFORE_WINDOW,
    kills: 999,
    deaths: 1,
  });
  // Stranger stats must not leak into the clan's roster-scoped combat totals.
  await seedStatPeriod({
    playerId: stranger,
    serverId: null,
    periodStart: WINDOW_FROM,
    kills: 500,
    deaths: 1,
  });

  await h.db.insert(playerSessions).values({
    playerId: memberOne,
    serverId: serverAId,
    connectedAt: new Date('2026-06-01T14:00:00.000Z'),
    disconnectedAt: new Date('2026-06-01T16:00:00.000Z'),
    mode: 'online',
  });
}, 60_000);

afterAll(async () => {
  await h.cleanup();
}, 60_000);

interface ClanStatsChartPoint {
  day: string;
  online_seconds: number;
  boost_seconds: number;
}
interface ClanStatsServerTotal {
  server_id: string;
  server_name: string | null;
  server_slug: string | null;
  online_seconds: number;
}
interface ClanStatsCombatMember {
  player_id: string;
  canonical_name: string;
  kills: number;
  deaths: number;
  revives: number;
  kd: number;
}
interface ClanStatsResponse {
  clan_id: string;
  from: string;
  to: string;
  roster_size: number;
  chart: ClanStatsChartPoint[];
  totals: {
    online_seconds: number;
    boost_seconds: number;
    primary_server: ClanStatsServerTotal | null;
  };
  primetime: {
    total_seconds: number;
    histogram: number[];
    rolling_average: number[];
    range: unknown;
  };
  combat: {
    kills: number;
    deaths: number;
    revives: number;
    kd: number;
    top: ClanStatsCombatMember[];
  };
}

describeIfDb('GET /api/v1/clans/:id/stats', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/clans/${clanId}/stats` });
    expect(res.statusCode).toBe(401);
  });

  it('rejects users without panel access with 403', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/clans/${clanId}/stats`,
      headers: { cookie: await loginAsSteam(NO_PANEL_STEAM) },
    });
    expect(res.statusCode).toBe(401);
  });

  it('returns 404 for an unknown clan id', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/clans/${uuidv7()}/stats`,
      headers: { cookie: await loginAsOwner(h) },
    });
    expect(res.statusCode).toBe(404);
  });

  it('returns 404 for a soft-deleted clan', async () => {
    const deletedId = uuidv7();
    await h.db
      .insert(clans)
      .values({ id: deletedId, name: 'Удалён статистика', deletedAt: new Date() });
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/clans/${deletedId}/stats`,
      headers: { cookie: await loginAsOwner(h) },
    });
    expect(res.statusCode).toBe(404);
  });

  it('rejects an inverted date range with 400', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/clans/${clanId}/stats?from=${WINDOW_TO}&to=${WINDOW_FROM}`,
      headers: { cookie: await loginAsOwner(h) },
    });
    expect(res.statusCode).toBe(400);
  });

  it('defaults to a trailing 30-day window when from/to are omitted', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/clans/${clanId}/stats`,
      headers: { cookie: await loginAsOwner(h) },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as ClanStatsResponse;
    const fromMs = Date.parse(`${body.from}T00:00:00.000Z`);
    const toMs = Date.parse(`${body.to}T00:00:00.000Z`);
    expect((toMs - fromMs) / 86_400_000).toBe(29);
  });

  it('aggregates chart/totals/primary_server/combat scoped to the roster and date range', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/clans/${clanId}/stats?from=${WINDOW_FROM}&to=${WINDOW_TO}`,
      headers: { cookie: await loginAsOwner(h) },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as ClanStatsResponse;

    expect(body.clan_id).toBe(clanId);
    expect(body.from).toBe(WINDOW_FROM);
    expect(body.to).toBe(WINDOW_TO);
    expect(body.roster_size).toBe(3);

    // 7 days inclusive from 2026-06-01 to 2026-06-07.
    expect(body.chart).toHaveLength(7);
    const chartOnlineSum = body.chart.reduce((sum, point) => sum + point.online_seconds, 0);
    expect(chartOnlineSum).toBe(body.totals.online_seconds);
    expect(body.totals.online_seconds).toBe(1000 + 2000 + 500 + 300);
    expect(body.totals.boost_seconds).toBe(100 + 50);

    const day1 = body.chart.find((point) => point.day === WINDOW_FROM);
    expect(day1?.online_seconds).toBe(1000 + 500);
    expect(day1?.boost_seconds).toBe(100);
    const day2 = body.chart.find((point) => point.day === '2026-06-02');
    expect(day2?.online_seconds).toBe(2000);

    expect(body.totals.primary_server?.server_id).toBe(serverAId);
    expect(body.totals.primary_server?.online_seconds).toBe(1000 + 2000 + 300);

    expect(body.combat.kills).toBe(10 + 5 + 8);
    expect(body.combat.deaths).toBe(2 + 3 + 4);
    expect(body.combat.revives).toBe(1 + 2);
    expect(body.combat.kd).toBeCloseTo((10 + 5 + 8) / (2 + 3 + 4), 6);

    expect(body.combat.top.map((member) => member.player_id)).toEqual([memberOne, memberTwo]);
    const topOne = body.combat.top[0];
    expect(topOne?.kills).toBe(15);
    expect(topOne?.deaths).toBe(5);
    expect(topOne?.kd).toBeCloseTo(3, 6);
    const topTwo = body.combat.top[1];
    expect(topTwo?.kills).toBe(8);
    expect(topTwo?.deaths).toBe(4);
    expect(topTwo?.kd).toBeCloseTo(2, 6);

    expect(body.primetime.histogram).toHaveLength(24);
    expect(body.primetime.rolling_average).toHaveLength(24);
    const histogramSum = body.primetime.histogram.reduce((sum, seconds) => sum + seconds, 0);
    expect(histogramSum).toBe(body.primetime.total_seconds);
    expect(body.primetime.total_seconds).toBeGreaterThan(0);
  });

  it('leaves seed rounds out of the clan combat figures, like the dossier (#272)', async () => {
    const day = '2026-04-08';
    for (const [startedAt, isSeed, kills, deaths] of [
      [`${day}T08:00:00Z`, true, 30, 0],
      [`${day}T12:00:00Z`, false, 4, 2],
    ] as const) {
      await h.db.execute(sql`
        WITH round AS (
          INSERT INTO matches (server_id, started_at, ended_at, is_seed)
          VALUES (${serverAId}::uuid, ${startedAt}::timestamptz,
                  ${startedAt}::timestamptz + interval '1 minute', ${isSeed})
          RETURNING id
        )
        INSERT INTO match_players (match_id, player_id, joined_at, play_seconds, kills, deaths)
        SELECT id, ${memberOne}::uuid, ${startedAt}::timestamptz, 600, ${kills}, ${deaths} FROM round
      `);
    }
    await recomputeLeaderboardPeriod(h.db.$client, { periodType: 'day', periodStart: day });

    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/clans/${clanId}/stats?from=${day}&to=${day}`,
      headers: { cookie: await loginAsOwner(h) },
    });

    expect(res.statusCode).toBe(200);
    const { combat } = res.json() as ClanStatsResponse;
    expect([combat.kills, combat.deaths]).toEqual([4, 2]);
  });

  it('buckets the exact seconds of each session into its UTC hour', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/clans/${clanId}/stats?from=${WINDOW_FROM}&to=${WINDOW_TO}`,
      headers: { cookie: await loginAsOwner(h) },
    });
    const body = res.json() as ClanStatsResponse;
    const expected = new Array<number>(24).fill(0);
    expected[14] = 3600;
    expected[15] = 3600;
    expect(body.primetime.histogram).toEqual(expected);
  });

  it('counts every session of a busy clan, the most recent included', async () => {
    const busyMember = await seedPlayer('Статист Активный', 873010);
    const busyClanId = uuidv7();
    await h.db.insert(clans).values({ id: busyClanId, name: 'Активный клан', tags: ['BSY'] });
    await h.db
      .insert(clanMembers)
      .values({ clanId: busyClanId, playerId: busyMember, memberRole: 'leader' });

    const windowStart = Date.parse('2026-07-01T00:00:00.000Z');
    const windowEnd = Date.parse('2026-07-06T00:00:00.000Z');
    const sessions: Array<{ connectedAt: Date; disconnectedAt: Date | null }> = Array.from(
      { length: 5000 },
      (_, index) => ({
        connectedAt: new Date(windowStart + index * 60_000),
        disconnectedAt: new Date(windowStart + index * 60_000 + 30_000),
      }),
    );
    // The newest session: it sits past the first 5000 by connected_at.
    sessions.push({
      connectedAt: new Date('2026-07-05T20:15:30.000Z'),
      disconnectedAt: new Date('2026-07-05T21:45:00.000Z'),
    });
    // Started before the window and still open: clipped to the window.
    sessions.push({
      connectedAt: new Date('2026-06-30T23:30:00.000Z'),
      disconnectedAt: null,
    });
    await h.db.insert(playerSessions).values(
      sessions.map((session) => ({
        playerId: busyMember,
        serverId: serverAId,
        connectedAt: session.connectedAt,
        disconnectedAt: session.disconnectedAt,
        mode: 'online' as const,
      })),
    );

    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/clans/${busyClanId}/stats?from=2026-07-01&to=2026-07-05`,
      headers: { cookie: await loginAsOwner(h) },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as ClanStatsResponse;
    const expected = bucketSessionsByLocalHour(sessions, 0, windowStart, windowEnd, windowEnd);
    expect(body.primetime.histogram).toEqual(expected);
    expect(body.primetime.total_seconds).toBe(expected.reduce((sum, value) => sum + value, 0));
  });

  it('returns a gracefully zeroed payload for a clan with no presence/combat data', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/clans/${emptyClanId}/stats?from=2026-01-01&to=2026-01-03`,
      headers: { cookie: await loginAsOwner(h) },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as ClanStatsResponse;
    expect(body.chart).toHaveLength(3);
    expect(body.chart.every((point) => point.online_seconds === 0)).toBe(true);
    expect(body.totals).toEqual({ online_seconds: 0, boost_seconds: 0, primary_server: null });
    expect(body.combat).toEqual({ kills: 0, deaths: 0, revives: 0, kd: 0, top: [] });
    expect(body.primetime.total_seconds).toBe(0);
    expect(body.primetime.range).toBeNull();
  });
});

describeIfDb('GET /api/v1/clans/:id/stats/export', () => {
  it('rejects unauthenticated requests with 401 json', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/clans/${clanId}/stats/export`,
    });
    expect(res.statusCode).toBe(401);
  });

  it('returns a CSV attachment with the daily chart rows', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/clans/${clanId}/stats/export?from=${WINDOW_FROM}&to=${WINDOW_TO}`,
      headers: { cookie: await loginAsOwner(h) },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toContain('attachment');
    expect(res.headers['content-disposition']).toContain(`clan-${clanId}-stats-`);
    const lines = res.body.trim().split('\r\n');
    expect(lines[0]).toBe('day,online_seconds,boost_seconds');
    expect(lines).toContain(`${WINDOW_FROM},1500,100`);
    expect(lines).toContain('2026-06-02,2000,50');
  });
});

describeIfDb('clan stats date-window bounds (#9)', () => {
  const statsPaths = ['stats', 'stats/export'] as const;

  it.each(statsPaths)('/%s rejects a non-calendar day with 400 instead of a 500', async (path) => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/clans/${clanId}/${path}?from=2024-12-01&to=2024-13-45`,
      headers: { cookie: await loginAsOwner(h) },
    });
    expect(res.statusCode).toBe(400);
  });

  it.each(statsPaths)('/%s rejects a window longer than 366 days with 400', async (path) => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/clans/${clanId}/${path}?from=2000-01-01&to=2026-06-07`,
      headers: { cookie: await loginAsOwner(h) },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_range' });
  });

  it('accepts a full 366-day window and returns one chart point per day', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/clans/${clanId}/stats?from=2024-01-01&to=2024-12-31`,
      headers: { cookie: await loginAsOwner(h) },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as ClanStatsResponse;
    expect(body.chart).toHaveLength(366);
    expect(body.chart[0]?.day).toBe('2024-01-01');
    expect(body.chart.at(-1)?.day).toBe('2024-12-31');
  });

  it.each(statsPaths)('/%s rejects a day outside the supported years with 400', async (path) => {
    for (const query of ['to=9999-12-31', 'from=1999-12-31&to=2000-01-05']) {
      const res = await h.app.inject({
        method: 'GET',
        url: `/api/v1/clans/${clanId}/${path}?${query}`,
        headers: { cookie: await loginAsOwner(h) },
      });
      expect(res.statusCode, query).toBe(400);
    }
  });

  it.each([
    ['a clan with a roster', () => clanId],
    ['an empty clan', () => emptyClanId],
  ])('walks a window ending on the last supported day for %s', async (_label, id) => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/clans/${id()}/stats?to=2999-12-31`,
      headers: { cookie: await loginAsOwner(h) },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as ClanStatsResponse;
    expect(body.chart).toHaveLength(30);
    expect(body.chart[0]?.day).toBe('2999-12-02');
    expect(body.chart.at(-1)?.day).toBe('2999-12-31');
  });

  it('walks a CSV export window ending on the last supported day', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/clans/${clanId}/stats/export?from=2999-12-30&to=2999-12-31`,
      headers: { cookie: await loginAsOwner(h) },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.trim().split('\r\n')).toEqual([
      'day,online_seconds,boost_seconds',
      '2999-12-30,0,0',
      '2999-12-31,0,0',
    ]);
  });
});
