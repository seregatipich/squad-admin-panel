import postgres from 'postgres';
import { expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';
import { createIsolatedPackageTestDatabase, migrateThrough } from './helpers/isolated-database.js';

const DATABASE_URL = process.env.DATABASE_URL;

/**
 * Migration 0165 (#254): drops `scheduled_tasks.rotation_index`, which 0164 kept for the release
 * before it, and leaves the restart tasks untouched.
 */
describeIfDb('migration 0165 drop_rotation_index', () => {
  it('drops the column and keeps restart tasks', async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    const isolated = await createIsolatedPackageTestDatabase(DATABASE_URL, 'db_drop_rotation', {
      throughMigration: '0164_drop_economy',
    });
    const sql = postgres(isolated.url, { max: 1, onnotice: () => undefined });
    try {
      const [server] = await sql<{ id: string }[]>`
        INSERT INTO servers (id, display_name, slug)
        VALUES (gen_random_uuid(), 'drop165', 'drop165') RETURNING id`;
      if (!server) throw new Error('server insert returned no row');
      const [restart] = await sql<{ id: string }[]>`
        INSERT INTO scheduled_tasks (server_id, name, task_type, params, recurrence)
        VALUES (${server.id}, 'nightly restart', 'restart', '{}', '0 5 * * *') RETURNING id`;
      if (!restart) throw new Error('scheduled task insert returned no row');

      await migrateThrough(sql, '0165_drop_rotation_index');

      const columns = await sql`
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'scheduled_tasks' AND column_name = 'rotation_index'`;
      expect(columns).toHaveLength(0);
      const tasks = await sql<{ id: string }[]>`
        SELECT id FROM scheduled_tasks WHERE server_id = ${server.id}`;
      expect(tasks).toEqual([{ id: restart.id }]);
    } finally {
      await sql.end({ timeout: 5 }).catch(() => undefined);
      await isolated.drop();
    }
  });
});
