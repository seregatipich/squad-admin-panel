import type { Diag } from '@squad/diag';
import { createWorkerLog, LONG_JOB_SESSION_TIMEOUTS, runWorker } from '@squad/worker-kit';
import type postgres from 'postgres';
import { pruneJournalTables } from './retention.js';

const log = createWorkerLog('event-partition');

const COMPONENT = 'worker-event-partition';

/**
 * Renders `date`'s UTC calendar day as an explicit-offset timestamp literal
 * (`2026-07-14T00:00:00Z`) for a partition bound. A bare `'2026-07-14'` is
 * resolved in the session `TimeZone`, so a non-UTC session would shift every
 * bound by its offset; the explicit `Z` pins it to UTC on any connection.
 */
export function utcDayBound(date: Date): string {
  return `${date.toISOString().slice(0, 10)}T00:00:00Z`;
}

/**
 * Hourly cron replacement for pg_partman's run_maintenance on the
 * `diagnostic_events` table. Creates day partitions for yesterday through
 * two days ahead so writes never land without a partition, and drops
 * partitions older than 24 hours.
 */
export async function ensureDiagPartitions(sql: postgres.Sql): Promise<void> {
  // Bounds are explicit UTC timestamps (see utcDayBound), so the session TimeZone does not matter.
  for (const offset of [-1, 0, 1, 2]) {
    const date = new Date(Date.now() + offset * 86_400_000);
    const yyyymmdd = date.toISOString().slice(0, 10).replace(/-/g, '');
    const partname = `diagnostic_events_${yyyymmdd}`;
    const from = utcDayBound(date);
    const to = utcDayBound(new Date(date.getTime() + 86_400_000));
    await sql.unsafe(
      `CREATE TABLE IF NOT EXISTS ${partname} PARTITION OF diagnostic_events FOR VALUES FROM ('${from}') TO ('${to}');`,
    );
    log.info({ partname }, 'ensured diag partition');
  }

  const cutoff = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10).replace(/-/g, '');
  const cutoffName = `diagnostic_events_${cutoff}`;
  const stale = await sql<{ partname: string }[]>`
    SELECT p.relname AS partname
    FROM pg_inherits
    JOIN pg_class p  ON p.oid = inhrelid
    JOIN pg_class pp ON pp.oid = inhparent
    WHERE pp.relname = 'diagnostic_events'
      AND p.relname < ${cutoffName}
  `;
  for (const { partname } of stale) {
    await sql.unsafe(`DROP TABLE IF EXISTS ${partname};`);
    log.info({ partname }, 'dropped stale diag partition');
  }
}

/** Months of history kept on the `events` table before a partition is dropped. */
const EVENTS_RETENTION_MONTHS = 24;

/**
 * How many months past the current one every monthly table gets a partition.
 * With the DEFAULT partitions of migrations 0117 and 0143 a worker that stays
 * down longer than this no longer loses writes: they are parked in the DEFAULT
 * partition and moved into the month's partition when the worker is back.
 */
export const MONTHS_AHEAD = 3;

/**
 * Upper bound a statement waits for a table lock while a partition is added.
 * The DDL needs ACCESS EXCLUSIVE on a DEFAULT partition, and everything that
 * reads the parent queues behind it; failing after this and retrying on the
 * next hourly tick is cheaper than stalling readers of the parent behind a
 * long-running query.
 */
const PARTITION_LOCK_TIMEOUT = '5s';

function monthPartitionName(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `events_${year}_${month}`;
}

/**
 * Hourly cron replacement for pg_partman's run_maintenance on the `events`
 * table. Ensures the current month and {@link MONTHS_AHEAD} months ahead have
 * partitions (so writes never land without one, see
 * {@link ensureDefaultBackedMonthlyPartitions}) and drops partitions entirely
 * older than the 24-month retention window. Mirrors ensureDiagPartitions()
 * above — no pg_partman.
 */
export async function ensureMonthlyPartitions(sql: postgres.Sql): Promise<void> {
  await ensureDefaultBackedMonthlyPartitions(sql, EVENTS_TABLE);

  const now = new Date();
  const cutoff = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - EVENTS_RETENTION_MONTHS, 1),
  );
  const cutoffName = monthPartitionName(cutoff);
  // Only the monthly partitions: `events_default` is never retention-dropped.
  const stale = await sql<{ partname: string }[]>`
    SELECT p.relname AS partname
    FROM pg_inherits
    JOIN pg_class p  ON p.oid = inhrelid
    JOIN pg_class pp ON pp.oid = inhparent
    WHERE pp.relname = 'events'
      AND p.relname ~ '^events_[0-9]{4}_[0-9]{2}$'
      AND p.relname < ${cutoffName}
  `;
  for (const { partname } of stale) {
    await sql.unsafe(`DROP TABLE IF EXISTS ${partname};`);
    log.info({ partname }, 'dropped stale events partition');
  }
}

/**
 * Ensures the current month and {@link MONTHS_AHEAD} months ahead have
 * partitions of `player_sessions`.
 *
 * The initial partitions were created by the PRES-1 migration and run out on a
 * fixed calendar date; without this rotation the RCON presence projection
 * (`reconcilePlayerSessions`) starts failing with "no partition of relation
 * player_sessions found" the moment the window is passed — and with it the
 * match rosters and the whole dossier that are assembled from those sessions.
 *
 * Unlike {@link ensureMonthlyPartitions}, nothing is dropped: sessions are the
 * source of lifetime playtime and are not subject to the `events` retention
 * window.
 */
export async function ensurePlayerSessionPartitions(sql: postgres.Sql): Promise<void> {
  await ensureDefaultBackedMonthlyPartitions(sql, PLAYER_SESSIONS_TABLE);
}

/** A monthly RANGE-partitioned table that has a `<name>_default` DEFAULT partition. */
export interface DefaultBackedMonthlyTable {
  /** Parent table; its monthly partitions are named `<name>_YYYY_MM`. */
  name: string;
  /** The timestamptz partition key. */
  keyColumn: string;
}

/** `events`: DEFAULT partition from migration 0143; retention in {@link ensureMonthlyPartitions}. */
const EVENTS_TABLE: DefaultBackedMonthlyTable = { name: 'events', keyColumn: 'occurred_at' };

/** `player_sessions`: DEFAULT partition from migration 0143; never dropped. */
const PLAYER_SESSIONS_TABLE: DefaultBackedMonthlyTable = {
  name: 'player_sessions',
  keyColumn: 'connected_at',
};

/**
 * Monthly tables whose partitions exist only thanks to this worker. Their
 * migrations created a fixed window of months (the pg_partman rotation their
 * SQL files assumed was never installed), and migration 0117 gave each a
 * DEFAULT partition. Nothing is dropped: no retention policy has been adopted
 * for the chat log, the bonus ledger or the combat feed. `events` and
 * `player_sessions` use the same rotation from their own steps.
 */
export const DEFAULT_BACKED_MONTHLY_TABLES: readonly DefaultBackedMonthlyTable[] = [
  { name: 'chat_messages', keyColumn: 'sent_at' },
  { name: 'bonus_transactions', keyColumn: 'created_at' },
  { name: 'combat_events', keyColumn: 'occurred_at' },
];

/**
 * Ensures the current month and {@link MONTHS_AHEAD} months ahead have
 * partitions of a DEFAULT-backed monthly table (issue #6).
 *
 * Without them `chat_messages` and `bonus_transactions` reject every insert
 * past the migration-created window ("no partition of relation … found for
 * row"), taking the chat log, bonus accruals, manual adjustments and VIP grants
 * down, and `combat_events` piles every row into its DEFAULT partition.
 *
 * Postgres refuses to add a partition whose range the DEFAULT partition still
 * holds rows for, so a missing month is built as a plain table, receives the
 * DEFAULT partition's rows for its range and is then attached — all in one
 * `DO` block, i.e. one transaction. The ACCESS EXCLUSIVE lock on the DEFAULT
 * partition keeps concurrent inserts from landing rows there between the move
 * and the attach; it is taken at most once per table per month, and waits at
 * most {@link PARTITION_LOCK_TIMEOUT} (a failed run is retried on the next
 * tick). Migration 0117 runs the same steps. Bounds are computed in UTC.
 *
 * Rows parked in the DEFAULT partition for a month before the current one (the
 * worker was down for longer than {@link MONTHS_AHEAD} months) stay there: they
 * remain queryable, but no partition is created for a past month.
 *
 * @param sql - Connection to the panel database.
 * @param table - The table to rotate; its name and key column are trusted
 *   constants, interpolated into DDL.
 * @throws The Postgres error when creating or attaching a partition fails.
 */
export async function ensureDefaultBackedMonthlyPartitions(
  sql: postgres.Sql,
  table: DefaultBackedMonthlyTable,
): Promise<void> {
  const now = new Date();
  const defaultPartition = `${table.name}_default`;
  for (let offset = 0; offset <= MONTHS_AHEAD; offset += 1) {
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
    const monthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset + 1, 1));
    const partname = `${table.name}_${monthStart.getUTCFullYear()}_${String(monthStart.getUTCMonth() + 1).padStart(2, '0')}`;
    const from = utcDayBound(monthStart);
    const to = utcDayBound(monthEnd);
    await sql.unsafe(`
      DO $$
      BEGIN
        IF to_regclass('${partname}') IS NOT NULL THEN
          RETURN;
        END IF;
        SET LOCAL lock_timeout = '${PARTITION_LOCK_TIMEOUT}';
        LOCK TABLE ${defaultPartition} IN ACCESS EXCLUSIVE MODE;
        CREATE TABLE ${partname} (LIKE ${table.name} INCLUDING DEFAULTS INCLUDING CONSTRAINTS);
        WITH moved AS (
          DELETE FROM ${defaultPartition}
          WHERE ${table.keyColumn} >= '${from}' AND ${table.keyColumn} < '${to}'
          RETURNING *
        )
        INSERT INTO ${partname} SELECT * FROM moved;
        ALTER TABLE ${table.name} ATTACH PARTITION ${partname} FOR VALUES FROM ('${from}') TO ('${to}');
      END$$;
    `);
    log.info({ partname }, `ensured ${table.name} partition`);
  }
}

/**
 * How long a `processed_events` idempotency claim is kept: the `events`
 * retention window. Past it the event itself has been dropped with its
 * partition, so the claim guards nothing — and within it a replayed envelope
 * is still rejected by the `events (event_id, occurred_at)` key as well.
 */
export const PROCESSED_EVENTS_RETENTION_MONTHS = EVENTS_RETENTION_MONTHS;

/**
 * Deletes `processed_events` claims older than
 * {@link PROCESSED_EVENTS_RETENTION_MONTHS} (UTC month boundary, matching the
 * `events` partition cutoff). Served by `processed_events_processed_at_idx`.
 */
export async function pruneProcessedEvents(sql: postgres.Sql): Promise<void> {
  const now = new Date();
  const cutoff = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - PROCESSED_EVENTS_RETENTION_MONTHS, 1),
  );
  const deleted = await sql`DELETE FROM processed_events WHERE processed_at < ${cutoff}`;
  if (deleted.count > 0) log.info({ count: deleted.count }, 'pruned processed_events');
}

/** Age past which a `scheduled_task_runs` history row is deleted. */
export const SCHEDULED_TASK_RUNS_RETENTION_DAYS = 90;
/**
 * Most history rows kept per scheduled task. A task whose dispatch keeps
 * failing is retried every scheduler tick (30 s) and logs a run each time, so
 * the age limit alone would still let one task pile up ~260 000 rows.
 */
export const SCHEDULED_TASK_RUNS_MAX_PER_TASK = 1000;

/**
 * Bounds the append-only `scheduled_task_runs` history: drops rows older than
 * {@link SCHEDULED_TASK_RUNS_RETENTION_DAYS}, then all but the newest
 * {@link SCHEDULED_TASK_RUNS_MAX_PER_TASK} rows of each task.
 */
export async function pruneScheduledTaskRuns(sql: postgres.Sql): Promise<void> {
  const cutoff = new Date(Date.now() - SCHEDULED_TASK_RUNS_RETENTION_DAYS * 86_400_000);
  const expired = await sql`DELETE FROM scheduled_task_runs WHERE executed_at < ${cutoff}`;
  const overflow = await sql`
    DELETE FROM scheduled_task_runs r
    USING (
      SELECT id,
             row_number() OVER (PARTITION BY task_id ORDER BY executed_at DESC, id DESC) AS rank
      FROM scheduled_task_runs
    ) ranked
    WHERE r.id = ranked.id
      AND ranked.rank > ${SCHEDULED_TASK_RUNS_MAX_PER_TASK}
  `;
  const count = (expired.count ?? 0) + (overflow.count ?? 0);
  if (count > 0) log.info({ count }, 'pruned scheduled_task_runs');
}

export interface PartitionTickDeps {
  sql: postgres.Sql;
  diag: Diag;
}

/**
 * One hourly maintenance pass: rotates every partitioned table and applies the
 * journal-table retention ({@link pruneJournalTables}). The steps run
 * independently; failures are collected into one `event_partition.run_failed`
 * diag event.
 */
export async function runPartitionTick(deps: PartitionTickDeps): Promise<void> {
  const { sql, diag } = deps;
  const failures: string[] = [];

  const results = await Promise.allSettled([
    ensureMonthlyPartitions(sql),
    ensureDiagPartitions(sql),
    ensurePlayerSessionPartitions(sql),
    ...DEFAULT_BACKED_MONTHLY_TABLES.map((table) =>
      ensureDefaultBackedMonthlyPartitions(sql, table),
    ),
    pruneProcessedEvents(sql),
    pruneScheduledTaskRuns(sql),
    pruneJournalTables(sql).then((pruned) => log.info({ pruned }, 'journal retention applied')),
  ]);
  for (const r of results) {
    if (r.status === 'rejected') {
      const message = r.reason instanceof Error ? r.reason.message : String(r.reason);
      log.error({ err: message }, 'partition rotation tick rejected');
      failures.push(message);
    }
  }

  if (failures.length > 0) {
    await diag.emit({
      component: COMPONENT,
      kind: 'event_partition.run_failed',
      severity: 'error',
      message: `partition rotation failed: ${failures.join('; ')}`,
      payload: { failures },
    });
  } else {
    await diag.emit({
      component: COMPONENT,
      kind: 'event_partition.run_ok',
      severity: 'info',
      message: 'partition rotation ok',
      payload: {},
    });
  }
}

runWorker({
  name: 'event-partition',
  log,
  entrypoint: import.meta.url,
  postgres: { options: { max: 1 }, timeouts: LONG_JOB_SESSION_TIMEOUTS },
  redis: { optional: true },
  heartbeatStatus: 'idle',
  setup: ({ sql, diag }) => ({
    ticks: [
      {
        intervalMs: 60 * 60 * 1000,
        overlap: 'allow',
        failureMessage: 'partition failed',
        run: () => runPartitionTick({ sql, diag }),
      },
    ],
  }),
});
