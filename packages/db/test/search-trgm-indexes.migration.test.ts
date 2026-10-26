import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';

/**
 * Migration 0145: the external-ban registry search (`ILIKE '%q%'` over four columns) and the
 * matches layer filter are served by pg_trgm GIN indexes.
 */
const DATABASE_URL = process.env.DATABASE_URL;

const SOURCE = '000000e5-0000-4000-8000-0000000000b1';
const SERVER = '000000e5-0000-4000-8000-0000000000b2';

let sql: postgres.Sql;

beforeAll(async () => {
  if (!DATABASE_URL) return;
  // One connection: the planner settings below are session-scoped.
  sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
  await sql`
    INSERT INTO external_ban_sources (id, name, url, format)
    VALUES (${SOURCE}, 'trgm-index-source', 'https://example.test/trgm', 'json_generic')
    ON CONFLICT (id) DO NOTHING`;
  await sql`
    INSERT INTO external_bans (source_id, steam_id64, eos_id, nickname, reason)
    SELECT ${SOURCE}, (76561198700000000 + g)::text, md5(g::text), 'TrgmNick' || g, 'trgm reason ' || g
    FROM generate_series(1, 4000) g`;
  await sql`
    INSERT INTO servers (id, display_name, slug) VALUES (${SERVER}, 'trgm-index-srv', 'trgm-index-srv')
    ON CONFLICT (id) DO NOTHING`;
  await sql`
    INSERT INTO matches (server_id, layer, started_at, ended_at)
    SELECT ${SERVER}, 'TrgmLayer_' || g, now() - (g || ' minutes')::interval,
           now() - (g || ' minutes')::interval + interval '1 second'
    FROM generate_series(1, 4000) g`;
  await sql`ANALYZE external_bans`;
  await sql`ANALYZE matches`;
  await sql`SET enable_seqscan = off`;
  // The partial btree indexes on the id columns could otherwise be scanned in full.
  await sql`SET enable_indexscan = off`;
  await sql`SET enable_indexonlyscan = off`;
});

afterAll(async () => {
  if (!sql) return;
  await sql`DELETE FROM matches WHERE server_id = ${SERVER}`;
  await sql`DELETE FROM servers WHERE id = ${SERVER}`;
  await sql`DELETE FROM external_ban_sources WHERE id = ${SOURCE}`;
  await sql.end({ timeout: 5 });
});

async function planOf(statement: string): Promise<string> {
  const rows = await sql.unsafe<{ 'QUERY PLAN': string }[]>(`EXPLAIN (COSTS OFF) ${statement}`);
  return rows.map((row) => row['QUERY PLAN']).join('\n');
}

describeIfDb('migration 0148 trigram search indexes', () => {
  it.each([
    ['nickname', 'external_bans_nickname_trgm_idx'],
    ['reason', 'external_bans_reason_trgm_idx'],
  ])('serves an ILIKE on external_bans.%s from %s', async (column, indexName) => {
    const plan = await planOf(`SELECT id FROM external_bans WHERE ${column} ILIKE '%7777%'`);
    expect(plan).toContain(`Bitmap Index Scan on ${indexName}`);
  });

  it('serves the registry search, an OR over the four columns, with a BitmapOr', async () => {
    const plan = await planOf(`
      SELECT id FROM external_bans
      WHERE nickname ILIKE '%7777%' OR reason ILIKE '%7777%' OR steam_id64 ILIKE '%7777%' OR eos_id ILIKE '%7777%'`);
    expect(plan).toContain('BitmapOr');
  });

  it('keeps all four registry trigram indexes', async () => {
    const rows = await sql<{ indexname: string }[]>`
      SELECT indexname FROM pg_indexes WHERE tablename = 'external_bans' AND indexname LIKE '%trgm%'`;
    expect(rows.map((row) => row.indexname).sort()).toEqual([
      'external_bans_eos_id_trgm_idx',
      'external_bans_nickname_trgm_idx',
      'external_bans_reason_trgm_idx',
      'external_bans_steam_id64_trgm_idx',
    ]);
  });

  it('serves the matches layer filter from matches_layer_trgm_idx', async () => {
    const plan = await planOf(`SELECT id FROM matches WHERE layer ILIKE '%layer_77%'`);
    expect(plan).toContain('Bitmap Index Scan on matches_layer_trgm_idx');
  });
});
