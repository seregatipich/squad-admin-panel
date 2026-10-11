import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';

/**
 * Migration 0147: the chat archive's `flaggedOnly` list reads a partial index
 * of flagged rows in newest-first order instead of filtering the whole
 * newest-first walk.
 */
const DATABASE_URL = process.env.DATABASE_URL;

const SERVER = '000000f7-0000-4000-8000-0000000000a1';
const PLAYER = '000000f7-0000-4000-9000-0000000000a2';

let sql: postgres.Sql;

beforeAll(async () => {
  if (!DATABASE_URL) return;
  // One connection: the planner settings below are session-scoped.
  sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
  await sql`
    INSERT INTO servers (id, display_name, slug) VALUES (${SERVER}, 'chat-flag-srv', 'chat-flag-srv')
    ON CONFLICT (id) DO NOTHING`;
  await sql`
    INSERT INTO players (id, canonical_name, canonical_name_normalized)
    VALUES (${PLAYER}, 'ChatFlagProbe', 'chatflagprobe') ON CONFLICT (id) DO NOTHING`;
  await sql`
    INSERT INTO chat_messages (player_id, server_id, sent_at, scope, message, is_flagged)
    SELECT ${PLAYER}, ${SERVER}, now() - (g || ' seconds')::interval, 'all', 'probe ' || g, g % 50 = 0
    FROM generate_series(1, 5000) g`;
  await sql`ANALYZE chat_messages`;
  await sql`SET enable_seqscan = off`;
});

afterAll(async () => {
  if (!sql) return;
  await sql`DELETE FROM chat_messages WHERE server_id = ${SERVER}`;
  await sql`DELETE FROM players WHERE id = ${PLAYER}`;
  await sql`DELETE FROM servers WHERE id = ${SERVER}`;
  await sql.end({ timeout: 5 });
});

describeIfDb('migration 0150 chat flagged index', () => {
  it('serves the flagged newest-first page from the partial index', async () => {
    const rows = await sql.unsafe<{ 'QUERY PLAN': string }[]>(`
      EXPLAIN (COSTS OFF)
      SELECT id FROM chat_messages WHERE is_flagged ORDER BY sent_at DESC, id DESC LIMIT 100`);
    const plan = rows.map((row) => row['QUERY PLAN']).join('\n');
    expect(plan).toMatch(/Index (Only )?Scan using chat_messages_\w+_flagged_sent_idx/);
  });

  it('leaves the parent index valid, which needs every partition index attached', async () => {
    const [row] = await sql<{ valid: boolean }[]>`
      SELECT i.indisvalid AS valid FROM pg_index i
      WHERE i.indexrelid = 'chat_messages_flagged_sent_idx'::regclass`;
    expect(row?.valid).toBe(true);
  });
});
