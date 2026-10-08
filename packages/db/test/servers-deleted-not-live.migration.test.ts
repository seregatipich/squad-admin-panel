import { readFileSync } from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';
import { expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';
import { createIsolatedPackageTestDatabase } from './helpers/isolated-database.js';

const DATABASE_URL = process.env.DATABASE_URL;

const MIGRATION_SQL = path.resolve(__dirname, '../drizzle/0141_servers_deleted_not_live.sql');

describeIfDb('migration 0141 servers_deleted_not_live (#144)', () => {
  it('repairs deleted rows with a live status, then refuses to store one', async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    const isolated = await createIsolatedPackageTestDatabase(DATABASE_URL, 'db_deleted_not_live', {
      throughMigration: '0140_banned_ip_rules',
    });
    const sql = postgres(isolated.url, { max: 1, onnotice: () => undefined });
    try {
      await sql`
        INSERT INTO servers (id, display_name, slug, status, deleted_at)
        VALUES
          (gen_random_uuid(), 'deleted running', 'del-running', 'running', now()),
          (gen_random_uuid(), 'deleted failed', 'del-failed', 'failed', now()),
          (gen_random_uuid(), 'live running', 'live-running', 'running', NULL)`;

      await sql.unsafe(readFileSync(MIGRATION_SQL, 'utf-8'));

      const statuses = async () =>
        Object.fromEntries(
          (await sql<{ slug: string; status: string }[]>`SELECT slug, status FROM servers`).map(
            (r) => [r.slug, r.status],
          ),
        );
      expect(await statuses()).toEqual({
        'del-running': 'stopped',
        'del-failed': 'failed',
        'live-running': 'running',
      });
      const [constraint] = await sql<{ convalidated: boolean }[]>`
        SELECT convalidated FROM pg_constraint WHERE conname = 'servers_deleted_not_live_chk'`;
      expect(constraint?.convalidated).toBe(true);

      // A deleted server cannot be given a live status, by insert or by update.
      await expect(
        sql`INSERT INTO servers (id, display_name, slug, status, deleted_at)
            VALUES (gen_random_uuid(), 'x', 'x-deleted', 'starting', now())`,
      ).rejects.toThrow(/servers_deleted_not_live_chk/);
      await expect(
        sql`UPDATE servers SET status = 'running' WHERE slug = 'del-running'`,
      ).rejects.toThrow(/servers_deleted_not_live_chk/);
      // A live server keeps every status, and a delete that stops it first works.
      await sql`UPDATE servers SET status = 'stopping' WHERE slug = 'live-running'`;
      await sql`UPDATE servers SET status = 'stopped', deleted_at = now() WHERE slug = 'live-running'`;

      // Idempotent: a second run recreates the constraint and changes nothing.
      await sql.unsafe(readFileSync(MIGRATION_SQL, 'utf-8'));
      expect((await statuses())['live-running']).toBe('stopped');
    } finally {
      await sql.end({ timeout: 5 }).catch(() => undefined);
      await isolated.drop();
    }
  }, 120_000);
});
