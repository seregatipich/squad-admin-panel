import type { Diag } from '@squad/diag';
import { createWorkerLog, LONG_JOB_SESSION_TIMEOUTS, runWorker } from '@squad/worker-kit';
import type postgres from 'postgres';
import { dropExpiredMonthlyPartitions, pruneMonthlyTable } from './monthly-retention.js';
import { pruneJournalTables } from './retention.js';
import {
  DEFAULT_RETENTION,
  loadRetentionConfig,
  type RetentionConfig,
} from './retention-config.js';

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
 * Creates the day partitions of `table` for yesterday through two days ahead, so writes never land
 * without a partition, and drops the ones older than the retention window. The partitions are
 * named `<table>_YYYYMMDD`; `table` is a trusted constant, interpolated into DDL.
 */
async function ensureDailyPartitions(
  sql: postgres.Sql,
  table: string,
  retentionDays: number,
): Promise<void> {
  // Bounds are explicit UTC timestamps (see utcDayBound), so the session TimeZone does not matter.
  for (const offset of [-1, 0, 1, 2]) {
    const date = new Date(Date.now() + offset * 86_400_000);
    const yyyymmdd = date.toISOString().slice(0, 10).replace(/-/g, '');
    const partname = `${table}_${yyyymmdd}`;
    const from = utcDayBound(date);
    const to = utcDayBound(new Date(date.getTime() + 86_400_000));
    await sql.unsafe(
      `CREATE TABLE IF NOT EXISTS ${partname} PARTITION OF ${table} FOR VALUES FROM ('${from}') TO ('${to}');`,
    );
    log.info({ partname }, `ensured ${table} partition`);
  }

  const cutoff = new Date(Date.now() - retentionDays * 86_400_000)
    .toISOString()
    .slice(0, 10)
    .replace(/-/g, '');
  const cutoffName = `${table}_${cutoff}`;
  const stale = await sql<{ partname: string }[]>`
    SELECT p.relname AS partname
    FROM pg_inherits
    JOIN pg_class p  ON p.oid = inhrelid
    JOIN pg_class pp ON pp.oid = inhparent
    WHERE pp.relname = ${table}
      AND p.relname < ${cutoffName}
  `;
  for (const { partname } of stale) {
    await sql.unsafe(`DROP TABLE IF EXISTS ${partname};`);
    log.info({ partname }, `dropped stale ${table} partition`);
  }
}

/**
 * Hourly cron replacement for pg_partman's run_maintenance on the
 * `diagnostic_events` table. Creates day partitions for yesterday through
 * two days ahead so writes never land without a partition, and drops
 * partitions older than the retention window.
 *
 * @param sql - Connection to the panel database.
 * @param retentionDays - Days of history kept; the default is one day (24 h).
 */
export async function ensureDiagPartitions(
  sql: postgres.Sql,
  retentionDays: number = DEFAULT_RETENTION.diagnosticEventsDays,
): Promise<void> {
  await ensureDailyPartitions(sql, 'diagnostic_events', retentionDays);
}

/**
 * The same rotation for `rcon_command_journal` (#185). Retention is a partition drop, which the
 * table's append-only trigger does not see.
 *
 * @param sql - Connection to the panel database.
 * @param retentionDays - Days of history kept; the default is 90.
 */
export async function ensureRconJournalPartitions(
  sql: postgres.Sql,
  retentionDays: number = DEFAULT_RETENTION.rconCommandJournalDays,
): Promise<void> {
  await ensureDailyPartitions(sql, 'rcon_command_journal', retentionDays);
}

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

/**
 * Hourly cron replacement for pg_partman's run_maintenance on the `events`
 * table. Ensures the current month and {@link MONTHS_AHEAD} months ahead have
 * partitions (so writes never land without one, see
 * {@link ensureDefaultBackedMonthlyPartitions}) and drops partitions entirely
 * older than the retention window. Mirrors ensureDiagPartitions() above — no
 * pg_partman. `events_default` is never retention-dropped.
 *
 * @param sql - Connection to the panel database.
 * @param retentionMonths - Months of history kept; the default is 24.
 */
export async function ensureMonthlyPartitions(
  sql: postgres.Sql,
  retentionMonths: number = DEFAULT_RETENTION.eventsMonths,
): Promise<void> {
  await ensureDefaultBackedMonthlyPartitions(sql, EVENTS_TABLE);

  for (const partname of await dropExpiredMonthlyPartitions(sql, 'events', retentionMonths)) {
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
 * Unlike {@link ensureMonthlyPartitions}, nothing is dropped here: sessions are
 * the source of lifetime playtime, so they are pruned only when an operator
 * sets `PLAYER_SESSIONS_RETENTION_MONTHS` (see {@link runPartitionTick}).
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

/** `events`: DEFAULT partition from migration 0144; retention in {@link ensureMonthlyPartitions}. */
const EVENTS_TABLE: DefaultBackedMonthlyTable = { name: 'events', keyColumn: 'occurred_at' };

/** `player_sessions`: DEFAULT partition from migration 0144; kept unless a window is configured. */
const PLAYER_SESSIONS_TABLE: DefaultBackedMonthlyTable = {
  name: 'player_sessions',
  keyColumn: 'connected_at',
};

const CHAT_MESSAGES_TABLE: DefaultBackedMonthlyTable = {
  name: 'chat_messages',
  keyColumn: 'sent_at',
};
const COMBAT_EVENTS_TABLE: DefaultBackedMonthlyTable = {
  name: 'combat_events',
  keyColumn: 'occurred_at',
};

/**
 * Monthly tables whose partitions exist only thanks to this worker. Their
 * migrations created a fixed window of months (the pg_partman rotation their
 * SQL files assumed was never installed), and migration 0117 gave each a
 * DEFAULT partition. Nothing is dropped by default: `chat_messages` and
 * `combat_events` have an opt-in window (`CHAT_MESSAGES_RETENTION_MONTHS`,
 * `COMBAT_EVENTS_RETENTION_MONTHS`). `events` and `player_sessions` use the
 * same rotation from their own steps. A table of a retired feature (#252) is
 * no longer rotated: nothing writes it, and a rollback's inserts land in its
 * DEFAULT partition.
 */
export const DEFAULT_BACKED_MONTHLY_TABLES: readonly DefaultBackedMonthlyTable[] = [
  CHAT_MESSAGES_TABLE,
  COMBAT_EVENTS_TABLE,
];

/**
 * Ensures the current month and {@link MONTHS_AHEAD} months ahead have
 * partitions of a DEFAULT-backed monthly table (issue #6).
 *
 * Without them every row past the migration-created window lands in the
 * DEFAULT partition, where it later blocks creating that month's partition.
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
 * Most history rows kept per scheduled task. A task whose dispatch keeps
 * failing is retried every scheduler tick (30 s) and logs a run each time, so
 * the age limit alone would still let one task pile up ~260 000 rows.
 */
export const SCHEDULED_TASK_RUNS_MAX_PER_TASK = 1000;

/**
 * Bounds the append-only `scheduled_task_runs` history: drops rows older than
 * `retentionDays`, then all but the newest {@link SCHEDULED_TASK_RUNS_MAX_PER_TASK}
 * rows of each task.
 *
 * @param sql - Connection to the panel database.
 * @param retentionDays - Age limit in days; the default is 90.
 */
export async function pruneScheduledTaskRuns(
  sql: postgres.Sql,
  retentionDays: number = DEFAULT_RETENTION.scheduledTaskRunsDays,
): Promise<void> {
  const cutoff = new Date(Date.now() - retentionDays * 86_400_000);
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
  /** Retention windows; defaults to {@link DEFAULT_RETENTION}. */
  retention?: RetentionConfig;
}

/**
 * One hourly maintenance pass: rotates every partitioned table and applies the
 * journal-table retention ({@link pruneJournalTables}) and the opt-in windows of
 * `chat_messages`, `combat_events` and `player_sessions`
 * ({@link pruneMonthlyTable}; a window of 0 keeps everything). The steps run
 * independently; failures are collected into one `event_partition.run_failed`
 * diag event.
 */
export async function runPartitionTick(deps: PartitionTickDeps): Promise<void> {
  const { sql, diag, retention = DEFAULT_RETENTION } = deps;
  const failures: string[] = [];

  const optionalWindows: [DefaultBackedMonthlyTable, number][] = [
    [CHAT_MESSAGES_TABLE, retention.chatMessagesMonths],
    [COMBAT_EVENTS_TABLE, retention.combatEventsMonths],
    [PLAYER_SESSIONS_TABLE, retention.playerSessionsMonths],
  ];

  const results = await Promise.allSettled([
    ensureMonthlyPartitions(sql, retention.eventsMonths),
    ensureDiagPartitions(sql, retention.diagnosticEventsDays),
    ensureRconJournalPartitions(sql, retention.rconCommandJournalDays),
    ensurePlayerSessionPartitions(sql),
    ...DEFAULT_BACKED_MONTHLY_TABLES.map((table) =>
      ensureDefaultBackedMonthlyPartitions(sql, table),
    ),
    pruneScheduledTaskRuns(sql, retention.scheduledTaskRunsDays),
    pruneJournalTables(sql, retention).then((pruned) =>
      log.info({ pruned }, 'journal retention applied'),
    ),
    ...optionalWindows.map(([table, months]) =>
      pruneMonthlyTable(sql, table.name, table.keyColumn, months).then((pruned) => {
        if (pruned.droppedPartitions.length > 0 || pruned.deletedDefaultRows > 0) {
          log.info({ table: table.name, ...pruned }, 'monthly retention applied');
        }
      }),
    ),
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
  setup: ({ sql, diag }) => {
    const retention = loadRetentionConfig();
    return {
      ticks: [
        {
          intervalMs: 60 * 60 * 1000,
          overlap: 'allow',
          failureMessage: 'partition failed',
          run: () => runPartitionTick({ sql, diag, retention }),
        },
      ],
    };
  },
});
