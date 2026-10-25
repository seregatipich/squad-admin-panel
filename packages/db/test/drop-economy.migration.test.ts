import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';
import {
  createIsolatedPackageTestDatabase,
  MIGRATIONS_FOLDER,
} from './helpers/isolated-database.js';

const DATABASE_URL = process.env.DATABASE_URL;

const DROPPED_TABLES = [
  'bonus_transactions',
  'economy_settings',
  'player_bonus_accruals',
  'vip_subscriptions',
  'vip_tiers',
];

/** `<table>.<name>` of every constraint (NOT NULL ones aside: column drops cover them) and index. */
async function constraintsAndIndexes(sql: postgres.Sql): Promise<string[]> {
  const rows = await sql<{ name: string }[]>`
    SELECT conrelid::regclass::text || '.' || conname AS name FROM pg_constraint
    WHERE connamespace = current_schema()::regnamespace AND conrelid <> 0 AND contype <> 'n'
    UNION
    SELECT tablename || '.' || indexname FROM pg_indexes WHERE schemaname = current_schema()`;
  return rows.map((row) => row.name).sort();
}

/**
 * Migration 0164 (#254, release 2 of the economy and broadcast-task removal): drops the economy
 * tables and retired columns, deletes `broadcast` scheduled tasks and narrows the task-type check,
 * starting from the schema release 1 (0163) left behind.
 */
describeIfDb('migration 0164 drop_economy', () => {
  it('drops the economy and broadcast-only schema, and keeps restart tasks', async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    const isolated = await createIsolatedPackageTestDatabase(DATABASE_URL, 'db_drop_economy', {
      throughMigration: '0163_role_expiry_settings',
    });
    const sql = postgres(isolated.url, { max: 1, onnotice: () => undefined });
    try {
      const [player] = await sql<{ id: string }[]>`
        INSERT INTO players (steam_id64, canonical_name, canonical_name_normalized, bonus_balance)
        VALUES (76561190000025401, 'drop254', 'drop254', 40) RETURNING id`;
      const [role] = await sql<{ id: string }[]>`
        INSERT INTO roles (id, name, can_manage_economy)
        VALUES (gen_random_uuid(), 'drop254-role', true) RETURNING id`;
      const [server] = await sql<{ id: string }[]>`
        INSERT INTO servers (id, display_name, slug)
        VALUES (gen_random_uuid(), 'drop254', 'drop254') RETURNING id`;
      if (!player || !role || !server) throw new Error('seed insert returned no row');

      await sql`
        INSERT INTO bonus_transactions (player_id, amount, type)
        VALUES (${player.id}, 40, 'adjust')`;
      await sql`
        INSERT INTO player_bonus_accruals (player_id, accrued_30d) VALUES (${player.id}, 40)`;
      await sql`
        INSERT INTO economy_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING`;
      const [tier] = await sql<{ id: string }[]>`
        INSERT INTO vip_tiers (id, name, role_id, price_bonuses, default_days)
        VALUES (gen_random_uuid(), 'drop254-tier', ${role.id}, 10, 30) RETURNING id`;
      if (!tier) throw new Error('tier insert returned no row');
      await sql`
        INSERT INTO vip_subscriptions
          (id, player_id, tier_id, renews_every_days, price_bonuses, next_renewal_at)
        VALUES (gen_random_uuid(), ${player.id}, ${tier.id}, 30, 10, now() + interval '30 days')`;
      await sql`
        INSERT INTO player_stat_periods
          (player_id, server_id, period_type, period_start, boost_seconds, bonus_points)
        VALUES (${player.id}, NULL, 'day', '2026-10-01', 60, 5)`;

      const [restart] = await sql<{ id: string }[]>`
        INSERT INTO scheduled_tasks (server_id, name, task_type, params, recurrence)
        VALUES (${server.id}, 'nightly restart', 'restart', '{}', '0 5 * * *') RETURNING id`;
      const [broadcast] = await sql<{ id: string }[]>`
        INSERT INTO scheduled_tasks (server_id, name, task_type, params, recurrence, rotation_index)
        VALUES (${server.id}, 'hourly notice', 'broadcast', '{"messages":["a","b"]}',
                '0 * * * *', 1)
        RETURNING id`;
      if (!restart || !broadcast) throw new Error('scheduled task insert returned no row');
      await sql`
        INSERT INTO scheduled_task_runs (task_id, status)
        VALUES (${restart.id}, 'executed'), (${broadcast.id}, 'executed')`;

      const before = await constraintsAndIndexes(sql);

      await migrate(drizzle(sql), { migrationsFolder: MIGRATIONS_FOLDER });

      const tables = await sql<{ name: string }[]>`
        SELECT relname AS name FROM pg_class
        WHERE relnamespace = current_schema()::regnamespace AND relkind IN ('r', 'p')
          AND (relname = ANY (${DROPPED_TABLES}) OR relname LIKE 'bonus\\_transactions\\_%')`;
      expect(tables).toEqual([]);

      const columns = await sql<{ column: string }[]>`
        SELECT table_name || '.' || column_name AS column FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND (table_name, column_name) IN (('players', 'bonus_balance'),
                                            ('roles', 'can_manage_economy'),
                                            ('player_stat_periods', 'bonus_points'),
                                            ('scheduled_tasks', 'rotation_index'))`;
      // rotation_index stays until 0165: the previous release still selects it.
      expect(columns).toEqual([{ column: 'scheduled_tasks.rotation_index' }]);

      // Exactly the retired objects of the surviving tables went; the boost half of the old
      // economy check came back under its own name; nothing else was dropped by CASCADE.
      const after = await constraintsAndIndexes(sql);
      const survivingBefore = before.filter(
        (name) => !DROPPED_TABLES.some((table) => name.startsWith(table)),
      );
      expect(survivingBefore.filter((name) => !after.includes(name))).toEqual([
        'player_stat_periods.player_stat_periods_bonus_idx',
        'player_stat_periods.player_stat_periods_economy_chk',
        'players.players_bonus_balance_desc_idx',
        'players.players_bonus_balance_nonneg_chk',
      ]);
      expect(after.filter((name) => !before.includes(name))).toEqual([
        'player_stat_periods.player_stat_periods_boost_seconds_chk',
      ]);

      const functions = await sql<{ name: string }[]>`
        SELECT proname AS name FROM pg_proc
        WHERE pronamespace = current_schema()::regnamespace
          AND prosrc ~* '(bonus_transactions|economy_settings|player_bonus_accruals|vip_tiers|vip_subscriptions|bonus_balance|can_manage_economy|bonus_points)'`;
      expect(functions).toEqual([]);

      const tasks = await sql<{ id: string; task_type: string }[]>`
        SELECT id, task_type FROM scheduled_tasks WHERE server_id = ${server.id}`;
      expect(tasks).toEqual([{ id: restart.id, task_type: 'restart' }]);
      const runs = await sql<{ task_id: string }[]>`
        SELECT task_id FROM scheduled_task_runs WHERE task_id IN (${restart.id}, ${broadcast.id})`;
      expect(runs).toEqual([{ task_id: restart.id }]);

      const [stats] = await sql<{ boost_seconds: number }[]>`
        SELECT boost_seconds FROM player_stat_periods WHERE player_id = ${player.id}`;
      expect(stats).toEqual({ boost_seconds: 60 });
      const [role254] = await sql<{ name: string }[]>`
        SELECT name FROM roles WHERE id = ${role.id}`;
      expect(role254).toEqual({ name: 'drop254-role' });

      await expect(
        sql`INSERT INTO scheduled_tasks (server_id, name, task_type, recurrence)
            VALUES (${server.id}, 'notice', 'broadcast', '0 * * * *')`,
      ).rejects.toThrow(/scheduled_tasks_task_type_check/);
      await expect(
        sql`UPDATE player_stat_periods SET boost_seconds = -1 WHERE player_id = ${player.id}`,
      ).rejects.toThrow(/player_stat_periods_boost_seconds_chk/);

      // The previous release's SELECTs still name the column, and a restart inserted without it
      // gets the default, so a rollback needs no manual step.
      expect(
        await sql`SELECT rotation_index FROM scheduled_tasks WHERE id = ${restart.id}`,
      ).toEqual([{ rotation_index: 0 }]);
    } finally {
      await sql.end({ timeout: 5 }).catch(() => undefined);
      await isolated.drop();
    }
  }, 120_000);
});
