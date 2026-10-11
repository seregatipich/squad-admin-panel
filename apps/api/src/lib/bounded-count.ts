import type { DatabaseClient } from '@squad/db';
import { sql } from 'drizzle-orm';

type CountTransaction = Parameters<Parameters<DatabaseClient['transaction']>[0]>[0];

/**
 * Runs an exact row count under a `statement_timeout`, for list headers whose
 * filters can match most of a very large table (the event journal, the chat
 * archive).
 *
 * The timeout is `SET LOCAL`, so it ends with the transaction and never leaks
 * to the pooled connection's next user. Any failure, not only the timeout,
 * answers `null`: the count is decoration next to the list, and an unknown
 * count must not turn a working list into an error.
 *
 * @param db - Database handle that can open a transaction.
 * @param timeoutMs - Longest the count may run, in whole milliseconds.
 * @param count - Runs the count with the transaction handle it is given.
 * @returns The count, or `null` when it could not be computed in time.
 */
export async function boundedCount(
  db: DatabaseClient,
  timeoutMs: number,
  count: (tx: CountTransaction) => Promise<number>,
): Promise<number | null> {
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql.raw(`SET LOCAL statement_timeout = ${Math.trunc(timeoutMs)}`));
      return count(tx);
    });
  } catch {
    return null;
  }
}
