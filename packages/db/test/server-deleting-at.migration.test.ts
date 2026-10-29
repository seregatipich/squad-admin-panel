import postgres from 'postgres';
import { expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';
import { createIsolatedPackageTestDatabase, migrateThrough } from './helpers/isolated-database.js';

const DATABASE_URL = process.env.DATABASE_URL;

/**
 * Migration 0178 (T06.1) adds the nullable `servers.deleting_at` claim column, so the previous
 * release keeps working against it.
 */
describeIfDb('migration 0178 server_deleting_at', () => {
  it('adds a nullable column without a default and leaves existing rows unclaimed', async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    const isolated = await createIsolatedPackageTestDatabase(
      DATABASE_URL,
      'db_server_deleting_at',
      {
        throughMigration: '0177_retire_reports_and_chat_commands',
      },
    );
    const sql = postgres(isolated.url, { max: 1, onnotice: () => undefined });
    try {
      await sql`INSERT INTO servers (id, display_name, slug)
        VALUES (gen_random_uuid(), 'deleting-at-srv', 'deleting-at-srv')`;
      await migrateThrough(sql, '0178_server_deleting_at');

      const columns = await sql`
        SELECT is_nullable, column_default, data_type FROM information_schema.columns
        WHERE table_name = 'servers' AND column_name = 'deleting_at'`;
      expect([...columns]).toEqual([
        {
          is_nullable: 'YES',
          column_default: null,
          data_type: 'timestamp with time zone',
        },
      ]);
      const rows = await sql`SELECT deleting_at FROM servers WHERE slug = 'deleting-at-srv'`;
      expect([...rows]).toEqual([{ deleting_at: null }]);
    } finally {
      await sql.end({ timeout: 5 }).catch(() => undefined);
      await isolated.drop();
    }
  }, 120_000);
});
