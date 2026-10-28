import postgres from 'postgres';
import { expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';
import { createIsolatedPackageTestDatabase, migrateThrough } from './helpers/isolated-database.js';

const DATABASE_URL = process.env.DATABASE_URL;

/**
 * Migration 0176 (T02.4) takes `role_expiry_settings` and `expiry_notifications` out of the
 * Drizzle schema without dropping them, so a rollback to the previous release still works.
 */
describeIfDb('migration 0176 retire_role_expiry_reminders', () => {
  it('keeps the retired tables for the previous release', async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    const isolated = await createIsolatedPackageTestDatabase(
      DATABASE_URL,
      'db_retire_role_expiry',
      {
        throughMigration: '0175_retire_clan_tag_protection',
      },
    );
    const sql = postgres(isolated.url, { max: 1, onnotice: () => undefined });
    try {
      await sql`
        INSERT INTO role_expiry_settings (id, windows_days)
        VALUES (1, '[5]'::jsonb)
        ON CONFLICT (id) DO UPDATE SET windows_days = '[5]'::jsonb`;
      await migrateThrough(sql, '0176_retire_role_expiry_reminders');

      const settingsRows = await sql`SELECT windows_days FROM role_expiry_settings WHERE id = 1`;
      expect([...settingsRows]).toEqual([{ windows_days: [5] }]);
      const tableRows =
        await sql`SELECT to_regclass('expiry_notifications') IS NOT NULL AS present`;
      expect([...tableRows]).toEqual([{ present: true }]);
    } finally {
      await sql.end({ timeout: 5 }).catch(() => undefined);
      await isolated.drop();
    }
  }, 120_000);
});
