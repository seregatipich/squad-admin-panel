import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';

/**
 * Migration 0143: every per-metric `player_stat_periods` board index ends in
 * `player_id`, so the leaderboard page query (`ORDER BY server_id, <metric>
 * DESC, player_id LIMIT n`, and its mirror for `order=asc`) is an index walk
 * with no sort node. Before the migration the plan needed a (top-N or
 * incremental) sort over the whole board.
 */
const DATABASE_URL = process.env.DATABASE_URL;

const BOARD_START = '2099-01-01';
const STEAM_BASE = 76561198900000000n;
const BOARD_SIZE = 4000;

const METRIC_COLUMNS = [
  'online_seconds',
  'seeding_seconds',
  'kills',
  'deaths',
  'teamkills',
  'revives',
  'kd_ratio',
  'matches_played',
  'boost_seconds',
  'bonus_points',
] as const;

let sql: postgres.Sql;

beforeAll(async () => {
  if (!DATABASE_URL) return;
  // One connection: the planner settings below are session-scoped.
  sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
  await sql`
    INSERT INTO players (id, steam_id64, canonical_name, canonical_name_normalized)
    SELECT gen_random_uuid(), ${STEAM_BASE.toString()}::bigint + g, 'RankIdx' || g, 'rankidx' || g
    FROM generate_series(1, ${BOARD_SIZE}) g`;
  await sql`
    INSERT INTO player_stat_periods
      (player_id, server_id, period_type, period_start, online_seconds, seeding_seconds, kills,
       deaths, teamkills, revives, kd_ratio, matches_played, boost_seconds, bonus_points)
    SELECT id, NULL, 'day', ${BOARD_START}::date, (steam_id64 % 7)::int, (steam_id64 % 5)::int,
           (steam_id64 % 11)::int, (steam_id64 % 13)::int, (steam_id64 % 3)::int,
           (steam_id64 % 17)::int, (steam_id64 % 4)::int, (steam_id64 % 19)::int,
           (steam_id64 % 23)::int, (steam_id64 % 29)::int
    FROM players
    WHERE steam_id64 >= ${STEAM_BASE.toString()}::bigint AND steam_id64 < ${(STEAM_BASE + 100_000n).toString()}::bigint`;
  await sql`ANALYZE player_stat_periods`;
  // With only a few thousand rows the planner may prefer a seq scan; the test
  // asks whether an index CAN serve the order, which is what the migration changes.
  await sql`SET enable_seqscan = off`;
  await sql`SET enable_bitmapscan = off`;
});

afterAll(async () => {
  if (!sql) return;
  await sql`
    DELETE FROM players
    WHERE steam_id64 >= ${STEAM_BASE.toString()}::bigint AND steam_id64 < ${(STEAM_BASE + 100_000n).toString()}::bigint`;
  await sql.end({ timeout: 5 });
});

async function planOf(statement: string): Promise<string> {
  const rows = await sql.unsafe<{ 'QUERY PLAN': string }[]>(`EXPLAIN (COSTS OFF) ${statement}`);
  return rows.map((row) => row['QUERY PLAN']).join('\n');
}

describeIfDb('migration 0143 leaderboard rank indexes', () => {
  it.each(METRIC_COLUMNS)('serves the descending page of %s with no sort', async (column) => {
    const plan = await planOf(`
      SELECT player_id FROM player_stat_periods
      WHERE period_type = 'day' AND period_start = '${BOARD_START}' AND server_id IS NULL
      ORDER BY server_id ASC, ${column} DESC NULLS LAST, player_id ASC LIMIT 20`);
    expect(plan).toMatch(/Index (Only )?Scan using player_stat_periods_\w+_idx/);
    expect(plan).not.toMatch(/Sort/);
  });

  it.each(METRIC_COLUMNS)('serves the ascending page of %s with no sort', async (column) => {
    const plan = await planOf(`
      SELECT player_id FROM player_stat_periods
      WHERE period_type = 'day' AND period_start = '${BOARD_START}' AND server_id IS NULL
      ORDER BY server_id DESC, ${column} ASC NULLS FIRST, player_id DESC LIMIT 20`);
    expect(plan).toMatch(/Index (Only )?Scan Backward using player_stat_periods_\w+_idx/);
    expect(plan).not.toMatch(/Sort/);
  });
});
