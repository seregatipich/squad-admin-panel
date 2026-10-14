import type postgres from 'postgres';
import { RETENTION_BATCH_SIZE } from './retention.js';

/** What one {@link pruneMonthlyTable} run removed. */
export interface MonthlyPruneResult {
  /** Monthly partitions dropped whole. */
  droppedPartitions: string[];
  /** Rows deleted from the table's DEFAULT partition. */
  deletedDefaultRows: number;
}

/**
 * First day (UTC) of the oldest month that is still kept: partitions of
 * earlier months lie entirely outside a `months`-month window.
 */
function oldestKeptMonth(months: number, now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months, 1));
}

function monthPartitionName(table: string, month: Date): string {
  const mm = String(month.getUTCMonth() + 1).padStart(2, '0');
  return `${table}_${month.getUTCFullYear()}_${mm}`;
}

/**
 * Drops the `<table>_YYYY_MM` partitions that lie entirely before the oldest
 * month of a `months`-month window (the current month plus the `months` before
 * it are kept). The DEFAULT partition is never dropped.
 *
 * @param sql - Connection to the panel database.
 * @param table - Partitioned parent table; a trusted constant, interpolated into DDL.
 * @param months - Length of the window, in months.
 * @param now - Reference instant, injectable for tests.
 * @returns The names of the dropped partitions.
 * @throws The Postgres error of the first failing statement.
 */
export async function dropExpiredMonthlyPartitions(
  sql: postgres.Sql,
  table: string,
  months: number,
  now: Date = new Date(),
): Promise<string[]> {
  const cutoffName = monthPartitionName(table, oldestKeptMonth(months, now));
  const stale = await sql<{ partname: string }[]>`
    SELECT p.relname AS partname
    FROM pg_inherits
    JOIN pg_class p  ON p.oid = inhrelid
    JOIN pg_class pp ON pp.oid = inhparent
    WHERE pp.relname = ${table}
      AND p.relname ~ ${`^${table}_[0-9]{4}_[0-9]{2}$`}
      AND p.relname < ${cutoffName}
    ORDER BY p.relname
  `;
  for (const { partname } of stale) {
    await sql.unsafe(`DROP TABLE IF EXISTS ${partname};`);
  }
  return stale.map((row) => row.partname);
}

/**
 * Bounds a monthly-partitioned table to a `months`-month window: drops whole
 * expired partitions (no row-by-row DELETE) and deletes expired rows still
 * parked in the table's DEFAULT partition in batches of `batchSize`, so that
 * backlog does not hold row locks in one long statement.
 *
 * Rows the DEFAULT partition holds are those written while the rotation was
 * down for longer than the partitions ahead; they are deleted by the same
 * month boundary the partitions use, so a row is never removed earlier than
 * its month's partition would have been.
 *
 * @param sql - Connection to the panel database.
 * @param table - Partitioned parent table; a trusted constant, interpolated into DDL.
 * @param keyColumn - The timestamptz partition key of `table`.
 * @param months - Length of the window in months; 0 or less keeps everything.
 * @param batchSize - Rows deleted per statement from the DEFAULT partition.
 * @param now - Reference instant, injectable for tests.
 * @throws The Postgres error of the first failing statement.
 */
export async function pruneMonthlyTable(
  sql: postgres.Sql,
  table: string,
  keyColumn: string,
  months: number,
  batchSize: number = RETENTION_BATCH_SIZE,
  now: Date = new Date(),
): Promise<MonthlyPruneResult> {
  if (months <= 0) return { droppedPartitions: [], deletedDefaultRows: 0 };

  const droppedPartitions = await dropExpiredMonthlyPartitions(sql, table, months, now);

  const cutoff = oldestKeptMonth(months, now);
  const defaultPartition = sql(`${table}_default`);
  let deletedDefaultRows = 0;
  for (;;) {
    const { count } = await sql`
      DELETE FROM ${defaultPartition} WHERE ctid IN (
        SELECT ctid FROM ${defaultPartition}
        WHERE ${sql(keyColumn)} < ${cutoff}
        LIMIT ${batchSize})`;
    deletedDefaultRows += count;
    if (!(count >= batchSize)) break;
  }
  return { droppedPartitions, deletedDefaultRows };
}
