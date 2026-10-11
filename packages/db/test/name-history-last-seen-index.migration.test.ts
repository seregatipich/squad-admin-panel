import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';

/**
 * Migration 0143: `player_name_history_last_seen_at_idx` (on `last_seen_at`
 * alone, read by no query) is gone, while the indexes the name-history
 * readers use stay.
 */
const DATABASE_URL = process.env.DATABASE_URL;

let sql: postgres.Sql;

beforeAll(() => {
  if (!DATABASE_URL) return;
  sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
});

afterAll(async () => {
  await sql?.end({ timeout: 5 });
});

describeIfDb('migration 0143 player_name_history index', () => {
  it('drops the unused last_seen_at index', async () => {
    const rows = await sql`
      SELECT 1 FROM pg_indexes
      WHERE tablename = 'player_name_history'
        AND indexname = 'player_name_history_last_seen_at_idx'
        AND schemaname = current_schema()`;
    expect(rows).toHaveLength(0);
  });

  it('keeps the indexes the name-history readers use', async () => {
    const rows = await sql<{ indexname: string }[]>`
      SELECT indexname FROM pg_indexes
      WHERE tablename = 'player_name_history' AND schemaname = current_schema()`;
    expect(rows.map((row) => row.indexname)).toEqual(
      expect.arrayContaining([
        'player_name_history_player_name_key',
        'player_name_history_name_normalized_idx',
        'player_name_history_name_normalized_trgm_idx',
      ]),
    );
  });
});
