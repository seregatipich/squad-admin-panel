import { readFileSync } from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';
import { expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';
import { createIsolatedPackageTestDatabase } from './helpers/isolated-database.js';

const DATABASE_URL = process.env.DATABASE_URL;

const MIGRATION_SQL = readFileSync(
  path.resolve(__dirname, '../drizzle/0161_config_snapshots.sql'),
  'utf-8',
);

describeIfDb('migration 0161 config_snapshots (#212)', () => {
  it('adds the token and state tables idempotently, with a unique hash and a server cascade', async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    const isolated = await createIsolatedPackageTestDatabase(DATABASE_URL, 'db_config_snapshots', {
      throughMigration: '0160_explicit_role_permissions',
    });
    const sql = postgres(isolated.url, { max: 1, onnotice: () => undefined });
    try {
      await sql.unsafe(MIGRATION_SQL);
      // A second run is a no-op: every statement is guarded.
      await sql.unsafe(MIGRATION_SQL);

      const [server] = await sql<{ id: string }[]>`
        INSERT INTO servers (id, display_name, slug, runtime)
        VALUES (gen_random_uuid(), 'Snapshot Host', 'snapshot-host', 'external') RETURNING id`;
      if (!server) throw new Error('server insert returned no row');
      await sql`INSERT INTO config_snapshot_tokens (id, server_id, token_hash)
        VALUES (gen_random_uuid(), ${server.id}, 'hash-1')`;
      await expect(
        sql`INSERT INTO config_snapshot_tokens (id, server_id, token_hash)
          VALUES (gen_random_uuid(), ${server.id}, 'hash-1')`,
      ).rejects.toThrow(/config_snapshot_tokens_token_hash_key/);
      await sql`INSERT INTO config_snapshot_state (server_id, received_at, files)
        VALUES (${server.id}, now(), ARRAY['Server.cfg'])`;

      await sql`DELETE FROM servers WHERE id = ${server.id}`;
      const [left] = await sql<{ tokens: number; states: number }[]>`
        SELECT (SELECT count(*)::int FROM config_snapshot_tokens) AS tokens,
               (SELECT count(*)::int FROM config_snapshot_state) AS states`;
      expect(left).toEqual({ tokens: 0, states: 0 });
    } finally {
      await sql.end({ timeout: 5 }).catch(() => undefined);
      await isolated.drop();
    }
  }, 120_000);
});
