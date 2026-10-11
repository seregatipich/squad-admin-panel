import postgres from 'postgres';
import { NO_SESSION_TIMEOUTS, sessionTimeoutParameters } from './client.js';

/**
 * Key of the session-level advisory lock that serializes migrator runs
 * ("SQMIGRAT" in ASCII). It is a single `bigint`, so it cannot collide with
 * the two-`int` keys the test helpers use.
 */
export const MIGRATION_ADVISORY_LOCK_KEY = 0x5351_4d49_4752_4154n;

/**
 * Runs `run` while holding the migrator's advisory lock.
 *
 * `drizzle-orm`'s `migrate()` takes no lock and its journal table has no
 * unique constraint, so two migrators started at once (a manual
 * `docker compose run --rm migrator` overlapping a deploy) race: measured on an
 * empty database they fail with `duplicate key … pg_extension_name_index` or
 * `deadlock detected` (40P01). With the lock the second run waits for the first
 * to finish and then finds nothing pending.
 *
 * The lock lives on its own connection so it is independent of the migration
 * transaction, and it carries no `lock_timeout`: waiting out another
 * migrator's long migration is the point. If this process dies, Postgres drops
 * the session and with it the lock.
 *
 * @param url - PostgreSQL connection URL (the same database the migrations target).
 * @param run - The work to serialize, typically `migrate()` plus role provisioning.
 * @param onWait - Called once when another migrator holds the lock, before waiting for it.
 * @returns Whatever `run` returns.
 * @throws Whatever `run` throws; the lock is released first.
 * @see https://www.postgresql.org/docs/current/explicit-locking.html#ADVISORY-LOCKS
 */
export async function withMigrationLock<T>(
  url: string,
  run: () => Promise<T>,
  onWait: () => void = () => undefined,
): Promise<T> {
  const lockConnection = postgres(url, {
    max: 1,
    connection: sessionTimeoutParameters(NO_SESSION_TIMEOUTS),
  });
  try {
    const key = MIGRATION_ADVISORY_LOCK_KEY.toString();
    const [attempt] = await lockConnection<{ acquired: boolean }[]>`
      SELECT pg_try_advisory_lock(${key}::bigint) AS acquired`;
    if (!attempt?.acquired) {
      onWait();
      await lockConnection`SELECT pg_advisory_lock(${key}::bigint)`;
    }
    return await run();
  } finally {
    await lockConnection.end({ timeout: 5 });
  }
}
