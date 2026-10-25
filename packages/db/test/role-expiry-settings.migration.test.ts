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

/**
 * Migration 0163 (#252) moves the role-expiry reminder settings into `role_expiry_settings` and
 * takes the retired economy columns out of the Drizzle schema without dropping them.
 */
async function upgradeFrom0162(
  namespace: string,
  seed: (sql: postgres.Sql) => Promise<void>,
): Promise<{ sql: postgres.Sql; drop: () => Promise<void> }> {
  if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
  const isolated = await createIsolatedPackageTestDatabase(DATABASE_URL, namespace, {
    throughMigration: '0162_remote_list_server_binding',
  });
  const sql = postgres(isolated.url, { max: 1, onnotice: () => undefined });
  await seed(sql);
  await migrate(drizzle(sql), { migrationsFolder: MIGRATIONS_FOLDER });
  return {
    sql,
    drop: async () => {
      await sql.end({ timeout: 5 }).catch(() => undefined);
      await isolated.drop();
    },
  };
}

describeIfDb('migration 0163 role_expiry_settings', () => {
  it('copies both reminder settings from the economy settings row', async () => {
    const { sql, drop } = await upgradeFrom0162('db_role_expiry_copy', async (seedSql) => {
      await seedSql`
        INSERT INTO economy_settings (id, vip_expiry_windows_days, vip_expiry_warn_in_game)
        VALUES (1, '[14, 2]'::jsonb, false)
        ON CONFLICT (id) DO UPDATE SET
          vip_expiry_windows_days = EXCLUDED.vip_expiry_windows_days,
          vip_expiry_warn_in_game = EXCLUDED.vip_expiry_warn_in_game`;
    });
    try {
      const rows = await sql<{ id: number; windows_days: number[]; warn_in_game: boolean }[]>`
        SELECT id, windows_days, warn_in_game FROM role_expiry_settings`;
      expect(rows).toEqual([{ id: 1, windows_days: [14, 2], warn_in_game: false }]);
    } finally {
      await drop();
    }
  }, 120_000);

  it('seeds the defaults when no economy settings row exists, and keeps the retired columns', async () => {
    const { sql, drop } = await upgradeFrom0162('db_role_expiry_default', async (seedSql) => {
      await seedSql`DELETE FROM economy_settings`;
    });
    try {
      const rows = await sql<{ windows_days: number[]; warn_in_game: boolean }[]>`
        SELECT windows_days, warn_in_game FROM role_expiry_settings`;
      expect(rows).toEqual([{ windows_days: [7, 3, 1], warn_in_game: true }]);

      // The previous release still reads these columns, so 0163 must not drop them.
      const retired = await sql<{ column: string }[]>`
        SELECT table_name || '.' || column_name AS column FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND (table_name, column_name) IN (('players', 'bonus_balance'),
                                            ('roles', 'can_manage_economy'),
                                            ('player_stat_periods', 'bonus_points'))
        ORDER BY 1`;
      expect(retired.map((row) => row.column)).toEqual([
        'player_stat_periods.bonus_points',
        'players.bonus_balance',
        'roles.can_manage_economy',
      ]);

      // Inserts that no longer name them still succeed through their defaults.
      await expect(
        sql`INSERT INTO players (canonical_name, canonical_name_normalized)
            VALUES ('re0163', 're0163')`,
      ).resolves.toBeDefined();
      await expect(sql`INSERT INTO role_expiry_settings (id) VALUES (2)`).rejects.toThrow(
        /role_expiry_settings_singleton/,
      );
    } finally {
      await drop();
    }
  }, 120_000);
});
