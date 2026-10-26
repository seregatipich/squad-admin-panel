import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';
import { createIsolatedPackageTestDatabase, migrateThrough } from './helpers/isolated-database.js';

const DATABASE_URL = process.env.DATABASE_URL;
const DRIZZLE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../drizzle');
// The migration is found by its slug and its predecessor by journal order, so renumbering the
// migration (another branch took its number) needs no edit here.
const JOURNAL_TAGS = (
  JSON.parse(readFileSync(path.join(DRIZZLE_DIR, 'meta/_journal.json'), 'utf8')) as {
    entries: { tag: string }[];
  }
).entries.map((entry) => entry.tag);
const MIGRATION_INDEX = JOURNAL_TAGS.findIndex((tag) =>
  tag.endsWith('_matches_one_open_per_server'),
);
const MIGRATION = JOURNAL_TAGS[MIGRATION_INDEX] as string;
const PREVIOUS_MIGRATION = JOURNAL_TAGS[MIGRATION_INDEX - 1] as string;
const MIGRATION_FILE = path.join(DRIZZLE_DIR, `${MIGRATION}.sql`);

type SqlClient = ReturnType<typeof postgres>;

async function insertServer(sql: SqlClient, slug: string): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO servers (id, display_name, slug) VALUES (gen_random_uuid(), ${slug}, ${slug})
    RETURNING id`;
  if (!row) throw new Error('server insert returned no row');
  return row.id;
}

async function insertMatch(
  sql: SqlClient,
  serverId: string,
  startedAt: string,
  closed: { endedAt: string; endReason: string } | null = null,
): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO matches (id, server_id, started_at, ended_at, end_reason, duration_seconds)
    VALUES (gen_random_uuid(), ${serverId}, ${startedAt}::timestamptz,
            ${closed?.endedAt ?? null}::timestamptz, ${closed?.endReason ?? null},
            ${closed ? sql`floor(extract(epoch FROM ${closed.endedAt}::timestamptz - ${startedAt}::timestamptz))::int` : null})
    RETURNING id`;
  if (!row) throw new Error('match insert returned no row');
  return row.id;
}

async function insertEvent(
  sql: SqlClient,
  serverId: string,
  kind: string,
  occurredAt: string,
): Promise<void> {
  await sql`
    INSERT INTO events (event_id, server_id, occurred_at, kind, payload)
    VALUES (gen_random_uuid(), ${serverId}, ${occurredAt}::timestamptz, ${kind}, '{}'::jsonb)`;
}

interface MatchState {
  ended_at: string | null;
  end_reason: string | null;
  duration_seconds: number | null;
}

async function stateOf(sql: SqlClient, matchId: string): Promise<MatchState> {
  const [row] = await sql<MatchState[]>`
    SELECT to_char(ended_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ended_at,
           end_reason, duration_seconds
      FROM matches WHERE id = ${matchId}`;
  if (!row) throw new Error('match vanished');
  return row;
}

/**
 * Migration `matches_one_open_per_server` (#186): a server has at most one open round. Rounds whose end was lost and that
 * have a successor are closed from the log's own evidence before the partial unique index is
 * built; the newest round of a server (possibly live) is never touched; `log_lost` is accepted.
 */
describeIfDb('migration matches_one_open_per_server', () => {
  it('closes open rounds that have a successor from the log evidence, keeps the newest open and enforces one open round per server', async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    const isolated = await createIsolatedPackageTestDatabase(DATABASE_URL, 'db_one_open_match', {
      throughMigration: PREVIOUS_MIGRATION,
    });
    const sql = postgres(isolated.url, { max: 1, onnotice: () => undefined });
    try {
      const serverA = await insertServer(sql, 'one-open-a');
      const serverB = await insertServer(sql, 'one-open-b');

      const endedByLine = await insertMatch(sql, serverA, '2026-09-08T17:36:58Z');
      const crashed = await insertMatch(sql, serverA, '2026-09-09T00:01:53Z');
      const noEvidence = await insertMatch(sql, serverA, '2026-09-09T16:18:33Z');
      const alreadyClosed = await insertMatch(sql, serverA, '2026-09-10T06:14:20Z', {
        endedAt: '2026-09-10T08:00:00Z',
        endReason: 'ended',
      });
      const newestOpen = await insertMatch(sql, serverA, '2026-09-15T20:00:17Z');
      const otherServerOpen = await insertMatch(sql, serverB, '2026-09-08T17:00:00Z');

      // Doubled lines (#191): the earliest end line inside the window wins.
      await insertEvent(sql, serverA, 'match.ended', '2026-09-08T18:17:11.482Z');
      await insertEvent(sql, serverA, 'match.ended', '2026-09-08T18:17:11.577Z');
      // Before the round started, and another server's line: both ignored.
      await insertEvent(sql, serverA, 'match.ended', '2026-09-08T17:00:00Z');
      await insertEvent(sql, serverB, 'match.ended', '2026-09-08T18:00:00Z');
      await insertEvent(sql, serverA, 'server.crashed', '2026-09-09T00:05:00Z');
      // Not an end marker.
      await insertEvent(sql, serverA, 'player.connected', '2026-09-09T17:00:00Z');
      // After the successor started: outside the round's window.
      await insertEvent(sql, serverA, 'match.ended', '2026-09-10T07:00:00Z');

      await migrateThrough(sql, MIGRATION);

      expect(await stateOf(sql, endedByLine)).toEqual({
        ended_at: '2026-09-08T18:17:11.482Z',
        end_reason: 'ended',
        duration_seconds: 2413,
      });
      expect(await stateOf(sql, crashed)).toEqual({
        ended_at: '2026-09-09T00:05:00.000Z',
        end_reason: 'server_crashed',
        duration_seconds: 187,
      });
      expect(await stateOf(sql, noEvidence)).toEqual({
        ended_at: '2026-09-10T06:14:20.000Z',
        end_reason: 'server_restarted',
        duration_seconds: 50147,
      });
      expect(await stateOf(sql, alreadyClosed)).toEqual({
        ended_at: '2026-09-10T08:00:00.000Z',
        end_reason: 'ended',
        duration_seconds: 6340,
      });
      expect((await stateOf(sql, newestOpen)).ended_at).toBeNull();
      expect((await stateOf(sql, otherServerOpen)).ended_at).toBeNull();

      const duplicates = await sql`
        SELECT server_id FROM matches WHERE ended_at IS NULL GROUP BY 1 HAVING count(*) > 1`;
      expect(duplicates).toHaveLength(0);
      expect(
        await sql`SELECT 1 FROM pg_indexes WHERE indexname = 'matches_one_open_per_server_key'`,
      ).toHaveLength(1);
      expect(await sql`SELECT 1 FROM matches WHERE duration_seconds < 0`).toHaveLength(0);

      await expect(insertMatch(sql, serverA, '2026-09-16T00:00:00Z')).rejects.toMatchObject({
        code: '23505',
        constraint_name: 'matches_one_open_per_server_key',
      });
      await insertMatch(sql, serverA, '2026-09-14T00:00:00Z', {
        endedAt: '2026-09-14T01:00:00Z',
        endReason: 'log_lost',
      });
      await expect(
        insertMatch(sql, serverB, '2026-09-14T00:00:00Z', {
          endedAt: '2026-09-14T01:00:00Z',
          endReason: 'nonsense',
        }),
      ).rejects.toMatchObject({ code: '23514' });
    } finally {
      await sql.end({ timeout: 5 }).catch(() => undefined);
      await isolated.drop();
    }
  });

  it('is idempotent: running the file again changes nothing and does not fail', async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    const isolated = await createIsolatedPackageTestDatabase(DATABASE_URL, 'db_one_open_rerun', {
      throughMigration: PREVIOUS_MIGRATION,
    });
    const sql = postgres(isolated.url, { max: 1, onnotice: () => undefined });
    try {
      const server = await insertServer(sql, 'one-open-rerun');
      await insertMatch(sql, server, '2026-09-08T17:36:58Z');
      await insertMatch(sql, server, '2026-09-09T00:01:53Z');
      await migrateThrough(sql, MIGRATION);
      const before = await sql`SELECT * FROM matches ORDER BY started_at`;

      const statements = (await readFile(MIGRATION_FILE, 'utf8')).split('--> statement-breakpoint');
      for (const statement of statements) await sql.unsafe(statement);

      expect(await sql`SELECT * FROM matches ORDER BY started_at`).toEqual(before);
    } finally {
      await sql.end({ timeout: 5 }).catch(() => undefined);
      await isolated.drop();
    }
  });
});
