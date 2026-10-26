import type { DatabaseClient } from '@squad/db';
import { errorMessage } from '@squad/shared-types';
import { sql } from 'drizzle-orm';
import type { Logger } from 'pino';

export const LOG_LOST_SWEEP_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Default silence after which an open round counts as lost: well above the longest round seen on
 * the one server with history (a seed round of 14.7 h), so a quiet seeding round is not cut short.
 */
export const DEFAULT_LOG_SILENCE_HOURS = 24;

/**
 * `events` kinds that only the log parser writes. `player.connected` and `rcon.players_polled` are
 * left out on purpose: the RCON worker keeps producing them while the log feed is dead.
 */
const LOG_ONLY_EVENT_KINDS = [
  'match.started',
  'match.ended',
  'server.ready',
  'server.stopped',
  'server.crashed',
  'ban.join_refused',
  'ban.observed',
  'rcon.admin_command',
];

type SweepLogger = Pick<Logger, 'info' | 'warn' | 'error'>;

export interface LogLostMatch {
  matchId: string;
  serverId: string;
}

/**
 * Reads `MATCH_LOG_SILENCE_HOURS`; a missing, non-numeric or non-positive value falls back to
 * {@link DEFAULT_LOG_SILENCE_HOURS}.
 *
 * @param raw - the environment value
 * @returns the silence threshold in milliseconds
 */
export function parseLogSilenceMs(raw: string | undefined): number {
  const hours = Number(raw);
  return (hours > 0 ? hours : DEFAULT_LOG_SILENCE_HOURS) * 60 * 60 * 1000;
}

/**
 * Closes the open rounds whose log feed went silent, as `end_reason = 'log_lost'` ("the end is not
 * known"). Nothing else closes the last round of a server whose feed died: `closeStaleMatches` runs
 * only when the next round opens (#186).
 *
 * The end is the last moment the log is known to have spoken for the server, never `now()`: the
 * newest of the round's start, a log-only `events` row and a `combat_events` row (combat lines come
 * only from the log) since the round began. The round is closed only when that moment is older than
 * `silenceMs`, so a long seed round whose lines keep arriving stays open. Idempotent: closed rounds
 * are not selected, and the update re-checks `ended_at IS NULL`.
 *
 * @param db - panel database
 * @param params.silenceMs - how long the log must have been silent
 * @param params.now - the reference time (injectable for tests)
 * @returns the rounds that were closed, so callers can drop cached lookups of their servers
 */
export async function closeLogLostMatches(
  db: DatabaseClient,
  params: { silenceMs: number; now?: Date },
): Promise<LogLostMatch[]> {
  const cutoff = new Date((params.now ?? new Date()).getTime() - params.silenceMs);
  const kinds = sql.join(
    LOG_ONLY_EVENT_KINDS.map((kind) => sql`${kind}`),
    sql`, `,
  );
  const rows = await db.execute<{ id: string; server_id: string }>(sql`
    WITH last_evidence AS (
      SELECT m.id,
             greatest(
               m.started_at,
               coalesce((SELECT max(e.occurred_at) FROM events e
                          WHERE e.server_id = m.server_id AND e.kind IN (${kinds})
                            AND e.occurred_at >= m.started_at), m.started_at),
               coalesce((SELECT max(c.occurred_at) FROM combat_events c
                          WHERE c.server_id = m.server_id
                            AND c.occurred_at >= m.started_at), m.started_at)
             ) AS at
        FROM matches m
       WHERE m.ended_at IS NULL
    )
    UPDATE matches m
       SET ended_at = le.at,
           end_reason = 'log_lost',
           winner = NULL,
           duration_seconds = floor(extract(epoch FROM le.at - m.started_at))::int
      FROM last_evidence le
     WHERE m.id = le.id AND m.ended_at IS NULL AND le.at < ${cutoff.toISOString()}::timestamptz
    RETURNING m.id, m.server_id`);
  return Array.from(rows, (row) => ({ matchId: row.id, serverId: row.server_id }));
}

export interface LogLostSweepDeps {
  /** Runs one sweep; production passes {@link closeLogLostMatches} bound to the database. */
  sweep: () => Promise<LogLostMatch[]>;
  log: SweepLogger;
  /** Called with the rounds a sweep closed, before it is logged. */
  onClosed: (closed: LogLostMatch[]) => void;
}

/**
 * Runs `sweep` now and every {@link LOG_LOST_SWEEP_INTERVAL_MS}, one at a time. A failing sweep is
 * logged and does not stop the schedule.
 *
 * @param deps - the sweep and its reporting
 * @returns a function that stops the schedule
 */
export function scheduleLogLostSweep(deps: LogLostSweepDeps): () => void {
  let stopped = false;
  let inFlight = false;
  const run = () => {
    if (stopped || inFlight) return;
    inFlight = true;
    deps
      .sweep()
      .then((closed) => {
        if (closed.length === 0) return;
        deps.onClosed(closed);
        deps.log.warn(
          { closed: closed.length, matches: closed },
          'closed open matches whose log went silent as log_lost',
        );
      })
      .catch((err) => deps.log.error({ err: errorMessage(err) }, 'log_lost sweep failed'))
      .finally(() => {
        inFlight = false;
      });
  };

  run();
  const interval = setInterval(run, LOG_LOST_SWEEP_INTERVAL_MS);
  return () => {
    stopped = true;
    clearInterval(interval);
  };
}
