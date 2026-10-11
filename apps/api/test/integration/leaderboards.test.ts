import {
  economySettings,
  playerNameHistory,
  playerStatPeriods,
  players,
  roles,
  servers,
} from '@squad/db/schema';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { invalidateAllPermissionCaches } from '../../src/lib/rbac.js';
import { createSession } from '../../src/lib/sessions.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from './harness.js';

const OWNER_STEAM = testSteamId(830001);
const NO_PANEL_STEAM = testSteamId(830002);

const SERVER_A = '019e0000-0000-7000-8000-0000000000c1';
const SERVER_B = '019e0000-0000-7000-8000-0000000000c2';

let h: IntegrationHarness;
let ownerCookie: string;
let alpha: string;
let bravo: string;
let charlie: string;

interface LeaderboardRow {
  rank: number;
  player_id: string;
  current_name: string;
  steam_id64: string | null;
  eos_id: string | null;
  metric_value: number;
  secondary: {
    online_seconds: number;
    seeding_seconds: number;
    kills: number;
    deaths: number;
    kd: number;
    matches_played: number;
    boost_seconds?: number;
    bonus_points?: number;
  };
}

interface LeaderboardBody {
  metric: string;
  period: string;
  period_start: string;
  server_id: string | null;
  available: boolean;
  economy_enabled?: boolean;
  total_rows: number;
  total_pages: number;
  rows: LeaderboardRow[];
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
    userAgent: 'leaderboards-test',
    ttlMs: 21_600_000,
  });
  return `__Host-sid=${token}`;
}

async function seedPlayer(steamSuffix: number, name: string, eosId: string): Promise<string> {
  const [row] = await h.db
    .insert(players)
    .values({
      steamId64: testSteamId(steamSuffix),
      canonicalName: name,
      canonicalNameNormalized: name.toLowerCase(),
      eosId,
    })
    .returning({ id: players.id });
  if (!row) throw new Error(`failed to seed player ${name}`);
  return row.id;
}

function fetchLeaderboard(query: string, cookie = ownerCookie) {
  return h.app.inject({
    method: 'GET',
    url: `/api/v1/leaderboards${query}`,
    headers: { cookie },
  });
}

beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: OWNER_STEAM, canonicalName: 'LeaderboardOwner' },
    bridge: makeFakeBridge(),
  });
  ownerCookie = await loginAsOwner(h);

  const queuePriority = await h.db
    .select({ id: roles.id })
    .from(roles)
    .where(eq(roles.name, 'QueuePriority'))
    .limit(1);
  await h.db.insert(players).values({
    steamId64: NO_PANEL_STEAM,
    canonicalName: 'LeaderboardNoPanel',
    canonicalNameNormalized: 'leaderboardnopanel',
    roleId: queuePriority[0]?.id ?? null,
  });

  await h.db.insert(servers).values([
    { id: SERVER_A, displayName: 'Server A', slug: 'lb-server-a' },
    { id: SERVER_B, displayName: 'Server B', slug: 'lb-server-b' },
  ]);

  alpha = await seedPlayer(830010, 'Alpha', 'eos-alpha');
  bravo = await seedPlayer(830011, 'Bravo', 'eos-bravo');
  charlie = await seedPlayer(830012, 'Charlie', 'eos-charlie');

  await h.db.insert(playerStatPeriods).values([
    {
      playerId: alpha,
      serverId: SERVER_A,
      periodType: 'alltime',
      periodStart: '1970-01-01',
      onlineSeconds: 5000,
      matchesPlayed: 4,
    },
    {
      playerId: alpha,
      serverId: SERVER_B,
      periodType: 'alltime',
      periodStart: '1970-01-01',
      onlineSeconds: 1000,
      matchesPlayed: 1,
    },
    {
      playerId: bravo,
      serverId: SERVER_A,
      periodType: 'alltime',
      periodStart: '1970-01-01',
      onlineSeconds: 3000,
      matchesPlayed: 2,
    },
    {
      playerId: charlie,
      serverId: SERVER_A,
      periodType: 'alltime',
      periodStart: '1970-01-01',
      onlineSeconds: 7000,
      matchesPlayed: 9,
    },
    {
      playerId: alpha,
      serverId: null,
      periodType: 'alltime',
      periodStart: '1970-01-01',
      onlineSeconds: 6000,
      matchesPlayed: 5,
    },
    {
      playerId: bravo,
      serverId: null,
      periodType: 'alltime',
      periodStart: '1970-01-01',
      onlineSeconds: 3000,
      matchesPlayed: 2,
    },
    {
      playerId: charlie,
      serverId: null,
      periodType: 'alltime',
      periodStart: '1970-01-01',
      onlineSeconds: 7000,
      matchesPlayed: 9,
    },
  ]);
});

afterAll(async () => {
  await h.cleanup();
});

describeIfDb('GET /api/v1/leaderboards', () => {
  it('requires panel_access', async () => {
    const noPanelCookie = await loginAsSteam(NO_PANEL_STEAM);
    const res = await fetchLeaderboard('?metric=online', noPanelCookie);
    expect(res.statusCode).toBe(401);
  });

  it('ranks the all-servers rollup by online time', async () => {
    const res = await fetchLeaderboard('?metric=online&period=alltime');
    expect(res.statusCode).toBe(200);
    const body = res.json() as LeaderboardBody;
    expect(body.available).toBe(true);
    expect(body.server_id).toBeNull();
    expect(body.rows.map((r) => r.current_name)).toEqual(['Charlie', 'Alpha', 'Bravo']);
    expect(body.rows.map((r) => r.rank)).toEqual([1, 2, 3]);
    expect(body.rows[0]?.metric_value).toBe(7000);
    expect(body.rows[1]?.steam_id64).toBe(testSteamId(830010).toString());
    expect(body.rows[1]?.eos_id).toBe('eos-alpha');
    expect(body.total_rows).toBe(3);
  });

  it('filters to a single server', async () => {
    const res = await fetchLeaderboard(`?metric=online&period=alltime&server_id=${SERVER_A}`);
    const body = res.json() as LeaderboardBody;
    expect(body.server_id).toBe(SERVER_A);
    expect(body.rows.map((r) => r.current_name)).toEqual(['Charlie', 'Alpha', 'Bravo']);
    expect(body.rows.find((r) => r.current_name === 'Alpha')?.metric_value).toBe(5000);
  });

  it('marks combat metrics available now that the recompute fills them (DOSSIER-4)', async () => {
    const res = await fetchLeaderboard('?metric=kills&period=alltime');
    const body = res.json() as LeaderboardBody;
    expect(body.available).toBe(true);
    // The seeded rows carry no kills, so the materialised metric is zero.
    expect(body.rows.every((r) => r.metric_value === 0)).toBe(true);
  });

  it('reports matches metric as available', async () => {
    const res = await fetchLeaderboard('?metric=matches&period=alltime');
    const body = res.json() as LeaderboardBody;
    expect(body.available).toBe(true);
    expect(body.rows[0]?.current_name).toBe('Charlie');
    expect(body.rows[0]?.metric_value).toBe(9);
  });

  it('paginates with a global rank and stable tie-break', async () => {
    const first = await fetchLeaderboard('?metric=online&period=alltime&limit=2&offset=0');
    const second = await fetchLeaderboard('?metric=online&period=alltime&limit=2&offset=2');
    const firstBody = first.json() as LeaderboardBody;
    const secondBody = second.json() as LeaderboardBody;
    expect(firstBody.rows.map((r) => r.rank)).toEqual([1, 2]);
    expect(secondBody.rows.map((r) => r.rank)).toEqual([3]);
    expect(firstBody.total_pages).toBe(2);
  });

  it('serves the second identical request from the redis cache', async () => {
    const miss = await fetchLeaderboard('?metric=online&period=alltime&limit=5&offset=0');
    const hit = await fetchLeaderboard('?metric=online&period=alltime&limit=5&offset=0');
    expect(miss.headers['x-cache']).toBe('miss');
    expect(hit.headers['x-cache']).toBe('hit');
    expect(hit.json()).toEqual(miss.json());
  });

  it('searches by partial nickname', async () => {
    const res = await fetchLeaderboard('?metric=online&period=alltime&search=alph');
    const body = res.json() as LeaderboardBody;
    expect(body.rows.map((r) => r.current_name)).toEqual(['Alpha']);
    expect(body.total_rows).toBe(1);
  });

  it('keeps the global rank of a player found by search (#176)', async () => {
    const byNick = await fetchLeaderboard('?metric=online&period=alltime&search=brav');
    const nickBody = byNick.json() as LeaderboardBody;
    expect(nickBody.rows.map((r) => [r.current_name, r.rank])).toEqual([['Bravo', 3]]);

    const ascending = await fetchLeaderboard('?metric=online&period=alltime&order=asc&search=alph');
    const ascBody = ascending.json() as LeaderboardBody;
    expect(ascBody.rows.map((r) => [r.current_name, r.rank])).toEqual([['Alpha', 2]]);
  });

  it('searches by exact steam_id64', async () => {
    const steam = testSteamId(830011).toString();
    const res = await fetchLeaderboard(`?metric=online&period=alltime&search=${steam}`);
    const body = res.json() as LeaderboardBody;
    expect(body.rows.map((r) => r.current_name)).toEqual(['Bravo']);
  });

  it('searches by exact eos_id', async () => {
    const res = await fetchLeaderboard('?metric=online&period=alltime&search=eos-charlie');
    const body = res.json() as LeaderboardBody;
    expect(body.rows.map((r) => r.current_name)).toEqual(['Charlie']);
  });

  it('searches by a historical nickname via player_name_history', async () => {
    await h.db.insert(playerNameHistory).values({
      playerId: bravo,
      name: 'OldNickForBravo',
      nameNormalized: 'oldnickforbravo',
    });
    const res = await fetchLeaderboard('?metric=online&period=alltime&search=oldnickfor');
    const body = res.json() as LeaderboardBody;
    expect(body.rows.map((r) => r.current_name)).toEqual(['Bravo']);
  });

  it('keeps a stable global rank across pages when metric values tie (tie-break player_id)', async () => {
    const tied = await h.db
      .insert(players)
      .values([
        {
          steamId64: testSteamId(830020),
          canonicalName: 'TieA',
          canonicalNameNormalized: 'tiea',
        },
        {
          steamId64: testSteamId(830021),
          canonicalName: 'TieB',
          canonicalNameNormalized: 'tieb',
        },
        {
          steamId64: testSteamId(830022),
          canonicalName: 'TieC',
          canonicalNameNormalized: 'tiec',
        },
        {
          steamId64: testSteamId(830023),
          canonicalName: 'TieD',
          canonicalNameNormalized: 'tied',
        },
      ])
      .returning({ id: players.id });
    const tiedIdsAscending = tied.map((p) => p.id).sort();
    await h.db.insert(playerStatPeriods).values(
      tied.map((p) => ({
        playerId: p.id,
        serverId: null,
        periodType: 'day',
        periodStart: '2026-06-15',
        onlineSeconds: 4242,
      })),
    );

    const staleKeys = await h.redis.keys('leaderboard:online:day:2026-06-15:*');
    if (staleKeys.length > 0) await h.redis.del(...staleKeys);

    const query = 'metric=online&period=day&period_start=2026-06-15';
    const firstPage = await fetchLeaderboard(`?${query}&per_page=2&page=1`);
    const secondPage = await fetchLeaderboard(`?${query}&per_page=2&page=2`);
    const firstBody = firstPage.json() as LeaderboardBody;
    const secondBody = secondPage.json() as LeaderboardBody;

    expect(firstBody.total_rows).toBe(4);
    expect(firstBody.total_pages).toBe(2);
    expect(firstBody.rows.map((r) => r.rank)).toEqual([1, 2]);
    expect(secondBody.rows.map((r) => r.rank)).toEqual([3, 4]);
    const paged = [...firstBody.rows, ...secondBody.rows].map((r) => r.player_id);
    expect(paged).toEqual(tiedIdsAscending);
  });

  async function seedTiedBoard(periodStart: string, namePrefix: string, steamSuffixBase: number) {
    const tied = await h.db
      .insert(players)
      .values(
        [1, 2, 3, 4].map((n) => ({
          steamId64: testSteamId(steamSuffixBase + n),
          canonicalName: `${namePrefix}${n}`,
          canonicalNameNormalized: `${namePrefix}${n}`.toLowerCase(),
        })),
      )
      .returning({ id: players.id, name: players.canonicalName });
    await h.db.insert(playerStatPeriods).values(
      tied.map((p) => ({
        playerId: p.id,
        serverId: null,
        periodType: 'day',
        periodStart,
        kills: 7,
      })),
    );
    const keys = await h.redis.keys(`leaderboard:kills:day:${periodStart}:*`);
    if (keys.length > 0) await h.redis.del(...keys);
    return tied.sort((left, right) => (left.id < right.id ? -1 : 1));
  }

  it('orders ascending as the exact mirror of descending, ties included', async () => {
    const tiedAscendingIds = (await seedTiedBoard('2026-06-16', 'MirrorTie', 830030)).map(
      (p) => p.id,
    );
    const query = 'metric=kills&period=day&period_start=2026-06-16';
    const desc = (await fetchLeaderboard(`?${query}&order=desc`)).json() as LeaderboardBody;
    const asc = (await fetchLeaderboard(`?${query}&order=asc`)).json() as LeaderboardBody;
    expect(desc.rows.map((r) => r.player_id)).toEqual(tiedAscendingIds);
    expect(asc.rows.map((r) => r.player_id)).toEqual([...tiedAscendingIds].reverse());
    expect(asc.rows.map((r) => r.rank)).toEqual([1, 2, 3, 4]);

    const ascSecondPage = (
      await fetchLeaderboard(`?${query}&order=asc&per_page=2&page=2`)
    ).json() as LeaderboardBody;
    expect(ascSecondPage.rows.map((r) => [r.player_id, r.rank])).toEqual([
      [tiedAscendingIds[1], 3],
      [tiedAscendingIds[0], 4],
    ]);
  });

  it('numbers a searched page by board position when metric values tie', async () => {
    const tied = await seedTiedBoard('2026-06-17', 'SearchTie', 830040);
    const query = 'metric=kills&period=day&period_start=2026-06-17&search=searchtie';

    const secondPage = (
      await fetchLeaderboard(`?${query}&per_page=2&page=2`)
    ).json() as LeaderboardBody;
    expect(secondPage.total_rows).toBe(4);
    expect(secondPage.rows.map((r) => [r.player_id, r.rank])).toEqual([
      [tied[2]?.id, 3],
      [tied[3]?.id, 4],
    ]);

    const single = tied[2];
    const exact = (
      await fetchLeaderboard(`?${query}${single?.name.slice(-1)}`)
    ).json() as LeaderboardBody;
    expect(exact.rows.map((r) => [r.player_id, r.rank])).toEqual([[single?.id, 3]]);
  });

  it('serves a cache hit as the stored string, byte for byte, with a JSON content type', async () => {
    const url = '?metric=online&period=alltime&limit=7&offset=0';
    const miss = await fetchLeaderboard(url);
    expect(miss.headers['content-type']).toMatch(/^application\/json/);
    const [cacheKey] = await h.redis.keys('leaderboard:online:alltime:1970-01-01:all:desc::7:0:*');
    if (!cacheKey) throw new Error('the miss did not write the cache');

    const stored = JSON.stringify(miss.json(), null, 2);
    await h.redis.set(cacheKey, stored, 'EX', 60);
    const hit = await fetchLeaderboard(url);
    expect(hit.headers['x-cache']).toBe('hit');
    expect(hit.headers['content-type']).toMatch(/^application\/json/);
    expect(hit.body).toBe(stored);
  });

  it('defaults to descending order and flips to ascending on request', async () => {
    const desc = await fetchLeaderboard('?metric=online&period=alltime');
    const asc = await fetchLeaderboard('?metric=online&period=alltime&order=asc');
    const descBody = desc.json() as LeaderboardBody;
    const ascBody = asc.json() as LeaderboardBody;
    expect(descBody.rows.map((r) => r.current_name)).toEqual(['Charlie', 'Alpha', 'Bravo']);
    expect(ascBody.rows.map((r) => r.current_name)).toEqual(['Bravo', 'Alpha', 'Charlie']);
    expect(ascBody.rows.map((r) => r.rank)).toEqual([1, 2, 3]);
  });

  it('reports combat stats as available (DOSSIER-4)', async () => {
    const res = await fetchLeaderboard('?metric=online&period=alltime');
    const body = res.json() as LeaderboardBody & { combat_available: boolean };
    expect(body.combat_available).toBe(true);
  });

  it('rejects a period_start that is not a real calendar date with 400, not 500', async () => {
    for (const query of [
      '?metric=online&period=day&period_start=9999-99-99',
      '?metric=online&period=day&period_start=2024-13-45',
      '?metric=online&period=season&period_start=2024-02-30',
    ]) {
      const res = await fetchLeaderboard(query);
      expect(res.statusCode, query).toBe(400);
      const serialized = res.body.toLowerCase();
      expect(serialized).not.toContain('select');
      expect(serialized).not.toContain('player_stat_periods');
    }
  });

  it('rejects an out-of-range page or offset with 400 instead of overflowing OFFSET', async () => {
    for (const query of [
      '?metric=online&period=alltime&page=9007199254740991&per_page=200',
      '?metric=online&period=alltime&offset=9007199254740991',
    ]) {
      const res = await fetchLeaderboard(query);
      expect(res.statusCode, query).toBe(400);
    }
  });

  it('treats LIKE wildcards in search literally', async () => {
    for (const search of ['%25', '_', 'alph_']) {
      const res = await fetchLeaderboard(`?metric=online&period=alltime&search=${search}`);
      expect(res.statusCode, search).toBe(200);
      const body = res.json() as LeaderboardBody;
      expect(body.total_rows, search).toBe(0);
    }
  });

  it('always leaves the search rate-limit key with a TTL, even if an earlier EXPIRE was lost', async () => {
    const rateKey = `ratelimit:leaderboard-search:127.0.0.1:${h.seed.ownerPlayerId}`;
    // A counter left without a TTL (EXPIRE failed or the process died between
    // INCR and EXPIRE) must not lock search forever.
    await h.redis.set(rateKey, '5');
    try {
      const res = await fetchLeaderboard('?metric=online&period=alltime&search=bravo');
      expect(res.statusCode).toBe(200);
      const ttl = await h.redis.ttl(rateKey);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(60);
    } finally {
      await h.redis.del(rateKey);
    }
  });

  it('logs the database error and returns an opaque envelope when the query fails', async () => {
    const logged = vi.spyOn(h.app.log, 'error');
    await h.db.execute(sql`ALTER TABLE player_stat_periods RENAME TO player_stat_periods_hidden`);
    try {
      const res = await fetchLeaderboard('?metric=online&period=alltime&limit=13');
      expect(res.statusCode).toBe(500);
      const body = res.json() as { error: { code: string; message: string } };
      expect(body.error.code).toBe('internal_error');
      const serialized = JSON.stringify(body).toLowerCase();
      expect(serialized).not.toContain('select');
      expect(serialized).not.toContain('player_stat_periods');
      expect(logged).toHaveBeenCalledWith(
        expect.objectContaining({ err: expect.anything() }),
        expect.any(String),
      );
    } finally {
      await h.db.execute(sql`ALTER TABLE player_stat_periods_hidden RENAME TO player_stat_periods`);
      logged.mockRestore();
    }
  });
});

describeIfDb('economy leaderboard gating (LEAD-4)', () => {
  const ECON_PERIOD = '2026-08-01';

  async function setEconomyEnabled(enabled: boolean) {
    await h.db
      .update(economySettings)
      .set({ economyEnabled: enabled })
      .where(eq(economySettings.id, 1));
    const keys = await h.redis.keys('leaderboard:*');
    if (keys.length > 0) await h.redis.del(...keys);
  }

  beforeAll(async () => {
    await h.db.insert(playerStatPeriods).values([
      {
        playerId: alpha,
        serverId: null,
        periodType: 'day',
        periodStart: ECON_PERIOD,
        onlineSeconds: 3600,
        boostSeconds: 200,
        bonusPoints: 1000,
      },
      {
        playerId: bravo,
        serverId: null,
        periodType: 'day',
        periodStart: ECON_PERIOD,
        onlineSeconds: 1800,
        boostSeconds: 400,
        bonusPoints: 500,
      },
    ]);
  });

  afterAll(async () => {
    await setEconomyEnabled(false);
  });

  it('hides the bonus metric entirely when economy is disabled', async () => {
    await setEconomyEnabled(false);
    const res = await fetchLeaderboard(`?metric=bonus&period=day&period_start=${ECON_PERIOD}`);
    expect(res.statusCode).toBe(200);
    const body = res.json() as LeaderboardBody;
    expect(body.available).toBe(false);
    expect(body.economy_enabled).toBe(false);
    expect(body.rows).toEqual([]);
    expect(body.total_rows).toBe(0);
  });

  it('omits bonus/boost from secondary on other metrics when economy is disabled', async () => {
    await setEconomyEnabled(false);
    const res = await fetchLeaderboard(`?metric=online&period=day&period_start=${ECON_PERIOD}`);
    const body = res.json() as LeaderboardBody;
    expect(body.economy_enabled).toBe(false);
    const row = body.rows.find((r) => r.player_id === alpha);
    expect(row?.secondary).not.toHaveProperty('bonus_points');
    expect(row?.secondary).not.toHaveProperty('boost_seconds');
  });

  it('ranks by bonus and exposes bonus/boost secondary when economy is enabled', async () => {
    await setEconomyEnabled(true);
    const res = await fetchLeaderboard(`?metric=bonus&period=day&period_start=${ECON_PERIOD}`);
    expect(res.statusCode).toBe(200);
    const body = res.json() as LeaderboardBody;
    expect(body.available).toBe(true);
    expect(body.economy_enabled).toBe(true);
    expect(body.rows.map((r) => r.player_id)).toEqual([alpha, bravo]);
    expect(body.rows[0]?.metric_value).toBe(1000);
    expect(body.rows[0]?.secondary.bonus_points).toBe(1000);
    expect(body.rows[0]?.secondary.boost_seconds).toBe(200);
  });

  it('ranks by boost seconds when economy is enabled', async () => {
    await setEconomyEnabled(true);
    const res = await fetchLeaderboard(`?metric=boost&period=day&period_start=${ECON_PERIOD}`);
    const body = res.json() as LeaderboardBody;
    expect(body.available).toBe(true);
    expect(body.rows.map((r) => r.player_id)).toEqual([bravo, alpha]);
    expect(body.rows[0]?.metric_value).toBe(400);
  });
});

describeIfDb('GET /api/v1/leaderboards — seeding metric (LEAD-6)', () => {
  const SEED_PERIOD = '2026-09-01';

  beforeAll(async () => {
    await h.db.insert(playerStatPeriods).values([
      // Per-server seeding rows.
      {
        playerId: charlie,
        serverId: SERVER_A,
        periodType: 'day',
        periodStart: SEED_PERIOD,
        seedingSeconds: 2000,
      },
      {
        playerId: alpha,
        serverId: SERVER_A,
        periodType: 'day',
        periodStart: SEED_PERIOD,
        seedingSeconds: 1200,
      },
      {
        playerId: alpha,
        serverId: SERVER_B,
        periodType: 'day',
        periodStart: SEED_PERIOD,
        seedingSeconds: 400,
      },
      {
        playerId: bravo,
        serverId: SERVER_A,
        periodType: 'day',
        periodStart: SEED_PERIOD,
        seedingSeconds: 800,
      },
      // All-servers rollup rows (server_id NULL) — alpha's rollup (1600) is the
      // sum of its two per-server rows, distinct from either one.
      {
        playerId: charlie,
        serverId: null,
        periodType: 'day',
        periodStart: SEED_PERIOD,
        seedingSeconds: 2000,
      },
      {
        playerId: alpha,
        serverId: null,
        periodType: 'day',
        periodStart: SEED_PERIOD,
        seedingSeconds: 1600,
      },
      {
        playerId: bravo,
        serverId: null,
        periodType: 'day',
        periodStart: SEED_PERIOD,
        seedingSeconds: 800,
      },
    ]);
  });

  it('is available and ranks top seeders across the all-servers rollup, descending', async () => {
    const res = await fetchLeaderboard(`?metric=seeding&period=day&period_start=${SEED_PERIOD}`);
    expect(res.statusCode).toBe(200);
    const body = res.json() as LeaderboardBody;
    expect(body.available).toBe(true);
    expect(body.server_id).toBeNull();
    expect(body.rows.map((r) => r.current_name)).toEqual(['Charlie', 'Alpha', 'Bravo']);
    expect(body.rows.map((r) => r.rank)).toEqual([1, 2, 3]);
    expect(body.rows[0]?.metric_value).toBe(2000);
    expect(body.rows[1]?.metric_value).toBe(1600);
    expect(body.total_rows).toBe(3);
  });

  it('exposes seeding_seconds in the secondary payload', async () => {
    const res = await fetchLeaderboard(`?metric=seeding&period=day&period_start=${SEED_PERIOD}`);
    const body = res.json() as LeaderboardBody;
    expect(body.rows[0]?.secondary.seeding_seconds).toBe(2000);
    expect(body.rows[1]?.secondary.seeding_seconds).toBe(1600);
  });

  it('honours server_id filtering — per-server seeding differs from the rollup', async () => {
    const res = await fetchLeaderboard(
      `?metric=seeding&period=day&period_start=${SEED_PERIOD}&server_id=${SERVER_A}`,
    );
    const body = res.json() as LeaderboardBody;
    expect(body.server_id).toBe(SERVER_A);
    expect(body.rows.map((r) => r.current_name)).toEqual(['Charlie', 'Alpha', 'Bravo']);
    // Alpha's SERVER_A seeding (1200) is not its all-servers rollup (1600).
    expect(body.rows.find((r) => r.current_name === 'Alpha')?.metric_value).toBe(1200);
  });
});
