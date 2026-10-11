import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';

/**
 * Migration 0144: the combat-log list orderings and the weapon substring filter
 * are served by indexes on the partitioned `combat_events`. Before it, `sort=damage`
 * and the unfiltered newest-first log read and sorted every partition, and the
 * weapon `ILIKE '%x%'` scanned them all.
 */
const DATABASE_URL = process.env.DATABASE_URL;

const SERVER = '000000c7-0000-4000-8000-0000000000a1';
const ROWS = 6000;

let sql: postgres.Sql;

beforeAll(async () => {
  if (!DATABASE_URL) return;
  // One connection: the planner settings below are session-scoped.
  sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
  await sql`
    INSERT INTO servers (id, display_name, slug) VALUES (${SERVER}, 'combat-index-srv', 'combat-index-srv')
    ON CONFLICT (id) DO NOTHING`;
  await sql`
    INSERT INTO combat_events (event_type, server_id, weapon, damage, occurred_at)
    SELECT 'damage', ${SERVER}, 'BP_IndexProbe_' || (g % 40), CASE WHEN g % 2 = 0 THEN (g % 97)::numeric END,
           now() - (g || ' seconds')::interval
    FROM generate_series(1, ${ROWS}) g`;
  await sql`ANALYZE combat_events`;
  await sql`SET enable_seqscan = off`;
  await sql`SET enable_bitmapscan = on`;
});

afterAll(async () => {
  if (!sql) return;
  await sql`DELETE FROM combat_events WHERE server_id = ${SERVER}`;
  await sql`DELETE FROM servers WHERE id = ${SERVER}`;
  await sql.end({ timeout: 5 });
});

async function planOf(statement: string): Promise<string> {
  const rows = await sql.unsafe<{ 'QUERY PLAN': string }[]>(`EXPLAIN (COSTS OFF) ${statement}`);
  return rows.map((row) => row['QUERY PLAN']).join('\n');
}

/** A Merge Append over ordered index scans prints `Sort Key`, but is not a Sort node. */
function hasSortNode(plan: string): boolean {
  return /^\s*(->\s+)?(Incremental )?Sort\s*$/m.test(plan);
}

describeIfDb('migration 0147 combat_events query indexes', () => {
  it('walks the damage index in both directions without a sort', async () => {
    const descending = await planOf(`
      SELECT id FROM combat_events WHERE damage IS NOT NULL
      ORDER BY damage DESC, id DESC LIMIT 100`);
    expect(descending).toMatch(/Index (Only )?Scan using combat_events_\w+_damage_idx/);
    expect(hasSortNode(descending)).toBe(false);

    const ascending = await planOf(`
      SELECT id FROM combat_events WHERE damage IS NOT NULL
      ORDER BY damage ASC, id ASC LIMIT 100`);
    expect(ascending).toMatch(/Index (Only )?Scan Backward using combat_events_\w+_damage_idx/);
    expect(hasSortNode(ascending)).toBe(false);
  });

  it('walks the occurred_at index for the unfiltered newest-first log', async () => {
    const plan = await planOf(`
      SELECT id FROM combat_events ORDER BY occurred_at DESC, id DESC LIMIT 100`);
    expect(plan).toMatch(/Index (Only )?Scan using combat_events_\w+_occurred_at_id_idx/);
    expect(hasSortNode(plan)).toBe(false);
  });

  it('serves a one-server damage page from the (server_id, damage, id) index', async () => {
    const plan = await planOf(`
      SELECT id FROM combat_events WHERE server_id = '${SERVER}' AND damage IS NOT NULL
      ORDER BY damage DESC, id DESC LIMIT 100`);
    expect(plan).toMatch(/Index (Only )?Scan using combat_events_\w+_server_damage_idx/);
    expect(hasSortNode(plan)).toBe(false);
  });

  it.each([
    [
      'damage',
      `damage IS NOT NULL AND (damage, id) < (50::numeric, 9000000::bigint)`,
      'damage_idx',
    ],
    [
      'time',
      `(occurred_at, id) < (now() - interval '1 hour', 9000000::bigint)`,
      'occurred_at_id_idx',
    ],
  ])('seeks a %s keyset cursor as an index condition', async (_name, predicate, indexSuffix) => {
    const order = predicate.startsWith('damage')
      ? 'damage DESC, id DESC'
      : 'occurred_at DESC, id DESC';
    const plan = await planOf(
      `SELECT id FROM combat_events WHERE ${predicate} ORDER BY ${order} LIMIT 100`,
    );
    expect(plan).toMatch(new RegExp(`Index (Only )?Scan using combat_events_\\w+_${indexSuffix}`));
    expect(plan).toMatch(/Index Cond: \(ROW\(\w+, id\) < ROW\(/);
  });

  it('serves the weapon substring filter from the trigram index', async () => {
    const plan = await planOf(`
      SELECT count(*) FROM combat_events WHERE weapon ILIKE '%indexprobe_7%'`);
    expect(plan).toMatch(/Bitmap Index Scan on combat_events_\w+_weapon_trgm_idx/);
  });

  it('leaves the parent indexes valid, which needs every partition index attached', async () => {
    const rows = await sql<{ name: string; valid: boolean }[]>`
      SELECT parent.relname AS name, i.indisvalid AS valid
      FROM pg_class parent
      JOIN pg_index i ON i.indexrelid = parent.oid
      WHERE parent.relname IN ('combat_events_damage_idx', 'combat_events_occurred_at_id_idx', 'combat_events_weapon_trgm_idx')`;
    expect(rows.map((row) => row.name).sort()).toEqual([
      'combat_events_damage_idx',
      'combat_events_occurred_at_id_idx',
      'combat_events_weapon_trgm_idx',
    ]);
    for (const row of rows) expect(row.valid, row.name).toBe(true);
  });
});
