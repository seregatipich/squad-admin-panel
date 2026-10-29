import type postgres from 'postgres';
import { utcDayKey } from '../presence/daily.js';

const DAY_MS = 86_400_000;
const DAY_SECONDS = 86_400;

/** Rolling window (in days) over which co-play is aggregated when served. */
export const COPLAY_WINDOW_DAYS = 90;

function dayNumberFromKey(day: string): number {
  return Math.floor(Date.parse(`${day}T00:00:00.000Z`) / DAY_MS);
}

export interface RecomputeCoplayInput {
  /** Inclusive first UTC day (YYYY-MM-DD) whose buckets are rebuilt. */
  fromDay: string;
  /** Inclusive last UTC day (YYYY-MM-DD) whose buckets are rebuilt. */
  toDay: string;
  now?: Date;
  /**
   * Postgres `statement_timeout` for the rebuild, e.g. `'540s'`; `'0'` removes the cap.
   * Defaults to {@link COPLAY_STATEMENT_TIMEOUT}.
   */
  statementTimeout?: string;
}

/** Cap on one rebuild statement, so a bad plan fails fast instead of running for hours (D-026). */
const COPLAY_STATEMENT_TIMEOUT = '540s';

/**
 * Rebuild the `player_coplay` daily buckets for every day in `[fromDay, toDay]`.
 *
 * For each unordered pair of players (`player_a_id < player_b_id`) that shared a
 * server during the window, the simultaneous-presence overlap of their sessions
 * is clipped to each UTC day and summed, and the number of overlapping session
 * pairs touching the day is counted. The day range is reconciled against the
 * stored buckets (unchanged rows are left alone), so the operation is idempotent: recomputing a single day (the nightly increment)
 * yields exactly the same rows as a full-window rebuild.
 *
 * `SET LOCAL` (see {@link pinCoplayPlan}) is safe only because `sql` is the root client, so
 * `sql.begin` opens a real transaction; a `TransactionSql` would make it a savepoint and the
 * settings would leak into the outer transaction.
 *
 * @returns the number of `player_coplay` rows written.
 */
export async function recomputeCoplayWindow(
  sql: postgres.Sql,
  input: RecomputeCoplayInput,
): Promise<number> {
  const window = coplayWindow(input);
  if (!window) return 0;

  // The window's buckets are reconciled, not deleted and re-inserted: a bucket
  // whose values did not change is not rewritten (the settled yesterday, every
  // hour), one that changed is updated in place, and one the session data no
  // longer produces is deleted. This avoids a day-sized burst of dead tuples per hour.
  return sql.begin(async (tx) => {
    await pinCoplayPlan(tx, input.statementTimeout);
    const [result] = await coplayWindowStatement(tx, window);
    return Number(result.written);
  });
}

/**
 * Test seam, not re-exported from the package barrel: plans the statement
 * {@link recomputeCoplayWindow} would run for the window, inside the same pinned transaction
 * (both call {@link pinCoplayPlan}), without executing it.
 *
 * @returns the lines of the `EXPLAIN` output, or an empty list for an empty window.
 */
export async function explainCoplayWindow(
  sql: postgres.Sql,
  input: RecomputeCoplayInput,
): Promise<string[]> {
  const window = coplayWindow(input);
  if (!window) return [];

  return sql.begin(async (tx) => {
    await pinCoplayPlan(tx, input.statementTimeout);
    const rows = await tx`EXPLAIN ${coplayWindowStatement(tx, window)}`;
    return rows.map((row) => String(row['QUERY PLAN']));
  });
}

interface CoplayWindow {
  fromDay: string;
  toDay: string;
  fromDayNumber: number;
  toDayNumber: number;
  now: Date;
}

function coplayWindow(input: RecomputeCoplayInput): CoplayWindow | null {
  const fromDayNumber = dayNumberFromKey(input.fromDay);
  const toDayNumber = dayNumberFromKey(input.toDay);
  if (toDayNumber < fromDayNumber) return null;
  return {
    fromDay: input.fromDay,
    toDay: input.toDay,
    fromDayNumber,
    toDayNumber,
    now: input.now ?? new Date(),
  };
}

/**
 * Pins the rebuild's plan and caps its run time for the current transaction.
 * Stale statistics on a freshly rotated `player_sessions` partition turned the `removed`
 * anti join into a quadratic Merge Anti Join that ran for hours (D-026): merge joins are
 * off, and a plan that is slow anyway is cancelled after `statementTimeout` instead of running on.
 */
async function pinCoplayPlan(
  tx: postgres.TransactionSql,
  statementTimeout: string = COPLAY_STATEMENT_TIMEOUT,
): Promise<void> {
  await tx`SET LOCAL enable_mergejoin = off`;
  await tx`SELECT set_config('statement_timeout', ${statementTimeout}, true)`;
}

function coplayWindowStatement(tx: postgres.TransactionSql, window: CoplayWindow) {
  const { fromDay, toDay, fromDayNumber, toDayNumber, now } = window;
  const windowStartEpoch = fromDayNumber * DAY_SECONDS;
  const windowEndEpoch = (toDayNumber + 1) * DAY_SECONDS;
  return tx<[{ written: number }]>`
      WITH new_rows AS (
      SELECT
        seg.player_a_id,
        seg.player_b_id,
        seg.server_id,
        (to_timestamp(seg.day_number * ${DAY_SECONDS}) AT TIME ZONE 'UTC')::date AS window_start,
        SUM(seg.seconds)::bigint AS overlap_seconds,
        COUNT(*)::int AS shared_session_count
      FROM (
        SELECT
          pairs.player_a_id,
          pairs.player_b_id,
          pairs.server_id,
          gd.day_number,
          (
            LEAST(pairs.ov_end, (gd.day_number + 1) * ${DAY_SECONDS})
            - GREATEST(pairs.ov_start, gd.day_number * ${DAY_SECONDS})
          )::int AS seconds
        FROM (
          SELECT
            sa.player_id AS player_a_id,
            sb.player_id AS player_b_id,
            sa.server_id AS server_id,
            GREATEST(
              EXTRACT(EPOCH FROM sa.connected_at),
              EXTRACT(EPOCH FROM sb.connected_at)
            ) AS ov_start,
            LEAST(
              EXTRACT(EPOCH FROM COALESCE(sa.disconnected_at, ${now}::timestamptz)),
              EXTRACT(EPOCH FROM COALESCE(sb.disconnected_at, ${now}::timestamptz))
            ) AS ov_end
          FROM player_sessions sa
          JOIN player_sessions sb
            ON sa.server_id = sb.server_id
           AND sa.player_id < sb.player_id
           AND sa.connected_at < COALESCE(sb.disconnected_at, ${now}::timestamptz)
           AND sb.connected_at < COALESCE(sa.disconnected_at, ${now}::timestamptz)
          WHERE sa.connected_at < to_timestamp(${windowEndEpoch})
            AND (
              sa.disconnected_at > to_timestamp(${windowStartEpoch})
              OR (sa.disconnected_at IS NULL AND ${now}::timestamptz > to_timestamp(${windowStartEpoch}))
            )
            AND sb.connected_at < to_timestamp(${windowEndEpoch})
            AND (
              sb.disconnected_at > to_timestamp(${windowStartEpoch})
              OR (sb.disconnected_at IS NULL AND ${now}::timestamptz > to_timestamp(${windowStartEpoch}))
            )
        ) pairs
        CROSS JOIN LATERAL generate_series(
          FLOOR(pairs.ov_start / ${DAY_SECONDS})::bigint,
          FLOOR(pairs.ov_end / ${DAY_SECONDS})::bigint
        ) AS gd(day_number)
        WHERE pairs.ov_end > pairs.ov_start
          AND gd.day_number BETWEEN ${fromDayNumber} AND ${toDayNumber}
      ) seg
      WHERE seg.seconds > 0
      GROUP BY seg.player_a_id, seg.player_b_id, seg.server_id, seg.day_number
      ),
      upserted AS (
        INSERT INTO player_coplay
          (player_a_id, player_b_id, server_id, window_start, overlap_seconds, shared_session_count)
        SELECT player_a_id, player_b_id, server_id, window_start, overlap_seconds, shared_session_count
        FROM new_rows
        ON CONFLICT (player_a_id, player_b_id, server_id, window_start) DO UPDATE
          SET overlap_seconds = EXCLUDED.overlap_seconds,
              shared_session_count = EXCLUDED.shared_session_count
          WHERE (player_coplay.overlap_seconds, player_coplay.shared_session_count)
            IS DISTINCT FROM (EXCLUDED.overlap_seconds, EXCLUDED.shared_session_count)
        RETURNING 1
      ),
      removed AS (
        DELETE FROM player_coplay pc
        WHERE pc.window_start >= ${fromDay}::date
          AND pc.window_start <= ${toDay}::date
          AND NOT EXISTS (
            SELECT 1 FROM new_rows n
            WHERE n.player_a_id = pc.player_a_id
              AND n.player_b_id = pc.player_b_id
              AND n.server_id = pc.server_id
              AND n.window_start = pc.window_start
          )
        RETURNING 1
      )
      SELECT count(*)::int AS written FROM new_rows
  `;
}

/**
 * Recompute the co-play buckets for the two most recent UTC days (yesterday and
 * today). Yesterday is the day the nightly cron settles; today is included so an
 * in-progress day is kept fresh. Idempotent — safe to run on every worker tick.
 */
export function recentCoplayWindow(now: Date = new Date()): { fromDay: string; toDay: string } {
  return {
    fromDay: utcDayKey(new Date(now.getTime() - DAY_MS)),
    toDay: utcDayKey(now),
  };
}

/**
 * Full rebuild of the co-play graph across every day that has session data.
 * Intended for the administrative "rebuild" command, not the nightly cron.
 *
 * @returns the number of `player_coplay` rows written.
 */
export async function recomputeCoplayForAllSessions(
  sql: postgres.Sql,
  now: Date = new Date(),
): Promise<number> {
  const [range] = await sql<{ min_at: Date | null; max_at: Date | null }[]>`
    SELECT MIN(connected_at) AS min_at,
           MAX(COALESCE(disconnected_at, ${now}::timestamptz)) AS max_at
    FROM player_sessions
  `;
  if (!range?.min_at || !range?.max_at) return 0;
  return recomputeCoplayWindow(sql, {
    fromDay: utcDayKey(new Date(range.min_at)),
    toDay: utcDayKey(new Date(range.max_at)),
    now,
    statementTimeout: '0',
  });
}

/**
 * Deletes the `player_coplay` buckets that fell out of the
 * {@link COPLAY_WINDOW_DAYS}-day read window.
 *
 * Every reader sums the last {@link COPLAY_WINDOW_DAYS} daily buckets (the
 * co-play partner list and the alt-candidate scorer), so rows older than that
 * are never read, yet the hourly rebuild only touches yesterday and today and
 * nothing else removed them: the table grew by a day of pair rows forever.
 * Rows from the cutoff day on are kept, one day more than the readers use.
 * Served by `player_coplay_window_start_idx`; idempotent.
 *
 * @param sql postgres.js connection
 * @param now reference clock; the window ends on its UTC day
 * @returns number of rows deleted
 */
export async function pruneCoplayOutsideWindow(
  sql: postgres.Sql,
  now: Date = new Date(),
): Promise<number> {
  const cutoffDay = utcDayKey(new Date(now.getTime() - COPLAY_WINDOW_DAYS * DAY_MS));
  const deleted = await sql`
    DELETE FROM player_coplay WHERE window_start < ${cutoffDay}::date
  `;
  return deleted.count;
}
