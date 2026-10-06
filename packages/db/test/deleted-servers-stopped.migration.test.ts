import { readFileSync } from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';
import { expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';
import { createIsolatedPackageTestDatabase } from './helpers/isolated-database.js';

const DATABASE_URL = process.env.DATABASE_URL;

const MIGRATION_SQL = path.resolve(__dirname, '../drizzle/0139_deleted_servers_stopped.sql');

describeIfDb('migration 0139 deleted_servers_stopped (#137)', () => {
  it('stops deleted servers that kept a live status and leaves every other row alone', async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    const isolated = await createIsolatedPackageTestDatabase(DATABASE_URL, 'db_deleted_stopped', {
      throughMigration: '0138_combat_events_match_uuid_backfill',
    });
    const sql = postgres(isolated.url, { max: 1, onnotice: () => undefined });
    try {
      await sql`
        INSERT INTO servers (id, display_name, slug, status, deleted_at)
        VALUES
          (gen_random_uuid(), 'deleted running', 'del-running', 'running', now()),
          (gen_random_uuid(), 'deleted starting', 'del-starting', 'starting', now()),
          (gen_random_uuid(), 'deleted stopping', 'del-stopping', 'stopping', now()),
          (gen_random_uuid(), 'deleted installing', 'del-installing', 'installing', now()),
          (gen_random_uuid(), 'deleted failed', 'del-failed', 'failed', now()),
          (gen_random_uuid(), 'deleted stopped', 'del-stopped', 'stopped', now()),
          (gen_random_uuid(), 'live running', 'live-running', 'running', NULL),
          (gen_random_uuid(), 'live starting', 'live-starting', 'starting', NULL),
          (gen_random_uuid(), 'live stopped', 'live-stopped', 'stopped', NULL)`;

      await sql.unsafe(readFileSync(MIGRATION_SQL, 'utf-8'));

      const statuses = async () =>
        Object.fromEntries(
          (await sql<{ slug: string; status: string }[]>`SELECT slug, status FROM servers`).map(
            (r) => [r.slug, r.status],
          ),
        );
      const expected = {
        'del-running': 'stopped',
        'del-starting': 'stopped',
        'del-stopping': 'stopped',
        'del-installing': 'stopped',
        'del-failed': 'failed',
        'del-stopped': 'stopped',
        'live-running': 'running',
        'live-starting': 'starting',
        'live-stopped': 'stopped',
      };
      expect(await statuses()).toEqual(expected);

      // Idempotent: a second run changes nothing.
      await sql.unsafe(readFileSync(MIGRATION_SQL, 'utf-8'));
      expect(await statuses()).toEqual(expected);
    } finally {
      await sql.end({ timeout: 5 }).catch(() => undefined);
      await isolated.drop();
    }
  }, 120_000);
});
