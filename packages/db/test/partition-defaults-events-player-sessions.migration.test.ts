import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';
import {
  createIsolatedPackageTestDatabase,
  MIGRATIONS_FOLDER,
} from './helpers/isolated-database.js';
import { migrationBySlug } from './helpers/migration-by-slug.js';

/**
 * `events` and `player_sessions` had no DEFAULT partition: an insert dated past
 * the last monthly partition (the event-partition worker down for longer than
 * its horizon) failed with `no partition of relation … found for row`. The
 * migration gives both a DEFAULT partition without taking a lock that blocks
 * the parent's readers or writers, and is safe to apply twice.
 */

const DATABASE_URL = process.env.DATABASE_URL;
const MIGRATION = migrationBySlug('partition_defaults_events_player_sessions');
const BEYOND_EVERY_PARTITION = '2099-06-15T12:00:00Z';

describeIfDb('migration partition_defaults_events_player_sessions', () => {
  it(
    'stores a row dated past the last partition instead of rejecting it',
    { timeout: 120_000 },
    async () => {
      if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
      const isolated = await createIsolatedPackageTestDatabase(
        DATABASE_URL,
        'db_partition_horizon',
        {
          throughMigration: MIGRATION.previousTag,
        },
      );
      const sql = postgres(isolated.url, { max: 1, onnotice: () => undefined });
      try {
        const [server] = await sql<{ id: string }[]>`
        INSERT INTO servers (id, display_name, slug)
        VALUES (gen_random_uuid(), 'Horizon', 'partition-horizon') RETURNING id`;
        const [player] = await sql<{ id: string }[]>`
        INSERT INTO players (steam_id64, canonical_name, canonical_name_normalized)
        VALUES ('76561190000060700', 'Horizon', 'horizon') RETURNING id`;
        const insertEvent = () => sql`
        INSERT INTO events (event_id, occurred_at, kind, payload)
        VALUES (gen_random_uuid(), ${BEYOND_EVERY_PARTITION}, 'horizon.probe', '{}'::jsonb)`;
        const insertSession = () => sql`
        INSERT INTO player_sessions (player_id, server_id, connected_at)
        VALUES (${player?.id as string}, ${server?.id as string}, ${BEYOND_EVERY_PARTITION})`;

        await expect(insertEvent()).rejects.toThrow(/no partition of relation "events" found/);
        await expect(insertSession()).rejects.toThrow(
          /no partition of relation "player_sessions" found/,
        );

        await migrate(drizzle(sql), { migrationsFolder: MIGRATIONS_FOLDER });
        // A second application changes nothing.
        await sql.unsafe(MIGRATION.sql);

        await insertEvent();
        await insertSession();

        for (const table of ['events', 'player_sessions']) {
          const defaults = await sql<{ name: string; bound: string }[]>`
          SELECT p.relname AS name, pg_get_expr(p.relpartbound, p.oid) AS bound
          FROM pg_inherits
          JOIN pg_class p  ON p.oid = inhrelid
          JOIN pg_class pp ON pp.oid = inhparent
          WHERE pp.relname = ${table} AND p.relname = ${`${table}_default`}`;
          expect(defaults, table).toEqual([{ name: `${table}_default`, bound: 'DEFAULT' }]);
          const [parked] = await sql.unsafe<{ n: number }[]>(
            `SELECT count(*)::int AS n FROM ${table}_default`,
          );
          expect(parked?.n, table).toBe(1);
        }
        // The existing monthly partitions and their rows are untouched.
        const [monthly] = await sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_inherits
        WHERE inhparent = 'events'::regclass AND inhrelid <> 'events_default'::regclass`;
        expect(monthly?.n).toBeGreaterThan(0);
      } finally {
        await sql.end({ timeout: 5 }).catch(() => undefined);
        await isolated.drop();
      }
    },
  );

  it(
    'attaches the DEFAULT partition without an ACCESS EXCLUSIVE lock on the parent',
    { timeout: 120_000 },
    async () => {
      if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
      const isolated = await createIsolatedPackageTestDatabase(DATABASE_URL, 'db_partition_lock', {
        throughMigration: MIGRATION.previousTag,
      });
      const sql = postgres(isolated.url, { max: 1, onnotice: () => undefined });
      try {
        const locks = await sql.begin(async (tx) => {
          await tx.unsafe(MIGRATION.sql);
          return tx<{ relation: string; mode: string }[]>`
          SELECT relation::regclass::text AS relation, mode
          FROM pg_locks
          WHERE pid = pg_backend_pid()
            AND relation IN ('events'::regclass, 'player_sessions'::regclass)`;
        });
        expect(locks.length).toBeGreaterThan(0);
        expect(locks.filter((lock) => lock.mode === 'AccessExclusiveLock')).toEqual([]);
      } finally {
        await sql.end({ timeout: 5 }).catch(() => undefined);
        await isolated.drop();
      }
    },
  );
});
