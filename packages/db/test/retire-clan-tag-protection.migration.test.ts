import postgres from 'postgres';
import { expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';
import { createIsolatedPackageTestDatabase, migrateThrough } from './helpers/isolated-database.js';

const DATABASE_URL = process.env.DATABASE_URL;

/**
 * Migration 0175 (T01.4) takes `clans.is_tag_protected` and `clan_guard_settings` out of the
 * Drizzle schema without dropping them, so a rollback to the previous release still works.
 */
describeIfDb('migration 0175 retire_clan_tag_protection', () => {
  it('keeps the retired column and table for the previous release', async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    const isolated = await createIsolatedPackageTestDatabase(DATABASE_URL, 'db_retire_clan_tag', {
      throughMigration: '0174_rcon_journal_rollup_connection',
    });
    const sql = postgres(isolated.url, { max: 1, onnotice: () => undefined });
    try {
      await sql`
        INSERT INTO clans (id, name, is_tag_protected)
        VALUES ('0192b7c0-0000-7000-8000-000000000014', 't014-clan', true)`;
      await sql`INSERT INTO clan_guard_settings (id) VALUES (1) ON CONFLICT DO NOTHING`;
      await migrateThrough(sql, '0175_retire_clan_tag_protection');

      const clanRows = await sql`SELECT is_tag_protected FROM clans WHERE name = 't014-clan'`;
      expect([...clanRows]).toEqual([{ is_tag_protected: true }]);
      const settingsRows = await sql`SELECT count(*)::int AS n FROM clan_guard_settings`;
      expect([...settingsRows]).toEqual([{ n: 1 }]);
    } finally {
      await sql.end({ timeout: 5 }).catch(() => undefined);
      await isolated.drop();
    }
  }, 120_000);
});
