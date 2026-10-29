import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';

/**
 * Migrations 0148-0150: the retention-delete indexes exist, the two unread `audit_log` indexes are
 * gone (the actor index stays: it backs a foreign key) and the churn tables carry their autovacuum
 * thresholds.
 */
const DATABASE_URL = process.env.DATABASE_URL;

let sql: postgres.Sql;

beforeAll(() => {
  if (!DATABASE_URL) return;
  // One connection: the planner setting below is session-scoped.
  sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
});

afterAll(async () => {
  await sql?.end({ timeout: 5 });
});

async function indexNames(): Promise<Set<string>> {
  const rows = await sql<{ indexname: string }[]>`
    SELECT indexname FROM pg_indexes WHERE schemaname = current_schema()`;
  return new Set(rows.map((row) => row.indexname));
}

describeIfDb('migration 0151 retention indexes', () => {
  it.each([
    'player_coplay_window_start_idx',
    'scheduled_task_runs_executed_at_idx',
    'admins_cfg_sync_outbox_relayed_idx',
  ])('creates %s', async (name) => {
    expect((await indexNames()).has(name)).toBe(true);
  });

  it('loses chat_command_invocations_created_at_idx with its table in migration 0182', async () => {
    expect((await indexNames()).has('chat_command_invocations_created_at_idx')).toBe(false);
  });

  it('serves the player_coplay window delete from its window_start index', async () => {
    await sql`SET enable_seqscan = off`;
    const rows = await sql.unsafe<{ 'QUERY PLAN': string }[]>(
      `EXPLAIN (COSTS OFF) DELETE FROM player_coplay WHERE window_start < '2000-01-01'`,
    );
    expect(rows.map((row) => row['QUERY PLAN']).join('\n')).toContain(
      'player_coplay_window_start_idx',
    );
  });
});

describeIfDb('migration 0152 audit_log indexes', () => {
  it('drops the action and target indexes nothing reads', async () => {
    const names = await indexNames();
    expect(names.has('audit_log_action_idx')).toBe(false);
    expect(names.has('audit_log_target_idx')).toBe(false);
  });

  it('keeps the actor index that backs the actor_player_id foreign key', async () => {
    expect((await indexNames()).has('audit_log_actor_player_idx')).toBe(true);
  });
});

describeIfDb('migration 0153 autovacuum thresholds', () => {
  it.each([
    'players',
    'player_name_history',
    'player_daily_presence',
    'player_coplay',
    'player_stat_periods',
  ])('sets the scale factors on %s', async (table) => {
    const [row] = await sql<{ reloptions: string[] | null }[]>`
      SELECT reloptions FROM pg_class
      WHERE relname = ${table} AND relnamespace = current_schema()::regnamespace`;
    expect(row?.reloptions).toEqual(
      expect.arrayContaining([
        'autovacuum_vacuum_scale_factor=0.05',
        'autovacuum_analyze_scale_factor=0.05',
      ]),
    );
  });
});
