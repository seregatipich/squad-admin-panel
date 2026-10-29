import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';
import { createIsolatedPackageTestDatabase, migrateThrough } from './helpers/isolated-database.js';

const DATABASE_URL = process.env.DATABASE_URL;

/**
 * Migration 0180 (T07.3) adds the `container_log_cursors` table: a new table only, so the previous
 * release keeps working against it, with a text cursor that keeps Docker's nanoseconds and a
 * cascade from `servers`.
 */
describeIfDb('migration 0180 container_log_cursors', () => {
  it('creates the table, keeps the nanosecond text and follows a deleted server', async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    const isolated = await createIsolatedPackageTestDatabase(
      DATABASE_URL,
      'db_container_log_cursors',
      { throughMigration: '0179_combat_events_victim_kit' },
    );
    const sql = postgres(isolated.url, { max: 1, onnotice: () => undefined });
    try {
      await migrateThrough(sql, '0180_container_log_cursors');

      const columns = await sql`
        SELECT column_name, data_type, is_nullable FROM information_schema.columns
        WHERE table_name = 'container_log_cursors' ORDER BY column_name`;
      expect([...columns]).toEqual([
        { column_name: 'container_started_at', data_type: 'text', is_nullable: 'NO' },
        { column_name: 'last_line_at', data_type: 'text', is_nullable: 'NO' },
        { column_name: 'server_id', data_type: 'uuid', is_nullable: 'NO' },
        { column_name: 'updated_at', data_type: 'timestamp with time zone', is_nullable: 'NO' },
      ]);

      const serverId = randomUUID();
      const cursor = '2026-10-29T10:00:03.300000001Z';
      await sql`INSERT INTO servers (id, display_name, slug) VALUES (${serverId}, 'cursor-srv', ${`cursor-${serverId}`})`;
      await sql`INSERT INTO container_log_cursors (server_id, last_line_at, container_started_at) VALUES (${serverId}, ${cursor}, 'run-1')`;
      const [stored] =
        await sql`SELECT last_line_at FROM container_log_cursors WHERE server_id = ${serverId}`;
      expect(stored?.last_line_at).toBe(cursor);

      await sql`DELETE FROM servers WHERE id = ${serverId}`;
      const left = await sql`SELECT 1 FROM container_log_cursors WHERE server_id = ${serverId}`;
      expect(left.count).toBe(0);
    } finally {
      await sql.end({ timeout: 5 }).catch(() => undefined);
      await isolated.drop();
    }
  }, 120_000);
});
