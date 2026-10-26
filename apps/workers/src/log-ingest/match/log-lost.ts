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
 * How long this process must have been reading a server's log before its silence counts. After a
 * restart the tail re-reads old lines first, so a healthy feed only proves itself with the first
 * new line; a sweep inside this window never closes the server's round.
 */
export const LOG_FEED_GRACE_MS = 10 * 60 * 1000;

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
 * What the process knows about the health of one server's log feed: the newest line time the
 * tails delivered and since when the process has been reading the log at all. A quiet but healthy
 * server still writes engine lines continuously, so this is a far better "is the feed alive"
 * signal than the parsed domain events, which a calm server may not produce for a whole day.
 *
 * The state lives in memory and starts empty on every restart; {@link LOG_FEED_GRACE_MS} covers
 * that gap.
 */
export class LogFeedMonitor {
  private readonly startedAt: number;
  private readonly attachedAt = new Map<string, number>();
  private readonly lastLineAt = new Map<string, number>();

  /** @param now - clock in epoch ms; injectable for tests */
  constructor(private readonly now: () => number = Date.now) {
    this.startedAt = now();
  }

  /** Notes that a tail for the server was started; the first attach is kept across redials. */
  attach(serverId: string): void {
    if (!this.attachedAt.has(serverId)) this.attachedAt.set(serverId, this.now());
  }

  /**
   * Notes the time a delivered log line carries. Only the newest is kept, and the line's own time
   * is used, so lines re-read from the past never make a dead feed look alive. A time ahead of the
   * clock (a wrong stamp in the log) is recorded as now: otherwise one such line would stay the
   * newest for the server and keep its round open until the clock caught up with it.
   */
  recordLine(serverId: string, lineAt: Date): void {
    const at = Math.min(lineAt.getTime(), this.now());
    if (at > (this.lastLineAt.get(serverId) ?? Number.NEGATIVE_INFINITY)) {
      this.lastLineAt.set(serverId, at);
    }
  }

  /**
   * @param serverId - the server
   * @returns when this process began reading the server's log (the process start for a server it
   *   never attached) and the newest line time seen, `null` when no line was delivered yet
   */
  observation(serverId: string): { observedSince: Date; lastLineAt: Date | null } {
    const lastLineAt = this.lastLineAt.get(serverId);
    return {
      observedSince: new Date(this.attachedAt.get(serverId) ?? this.startedAt),
      lastLineAt: lastLineAt === undefined ? null : new Date(lastLineAt),
    };
  }
}

/**
 * Closes the open rounds whose log feed went silent, as `end_reason = 'log_lost'` ("the end is not
 * known"). Nothing else closes the last round of a server whose feed died: `closeStaleMatches` runs
 * only when the next round opens (#186).
 *
 * A round is lost only when the FEED is silent, never merely because nothing happened: the newest
 * of the lines the tails delivered (`feed`, by the line's own time), the round's start, a log-only
 * `events` row and a `combat_events` row since the round began must be older than `silenceMs`. A
 * server whose log still delivers lines keeps its round, however quiet the game is. The round ends
 * at that newest moment, never at `now()`. A server this process has read for less than
 * {@link LOG_FEED_GRACE_MS} is skipped, so the sweep that runs at process start never closes a
 * round and the first closure after a restart is the next hourly sweep. Idempotent: closed rounds are not selected, and the update
 * re-checks `ended_at IS NULL`.
 *
 * Remaining limit: a feed that comes back while the round is still live does not reopen it; the
 * round's own `match.ended` then finds it closed and its winner and tickets stay unrecorded.
 *
 * @param db - panel database
 * @param params.silenceMs - how long the log must have been silent
 * @param params.feed - the tails' view of each server's log feed
 * @param params.now - the reference time (injectable for tests)
 * @returns the rounds that were closed, so callers can drop cached lookups of their servers
 */
export async function closeLogLostMatches(
  db: DatabaseClient,
  params: { silenceMs: number; feed: LogFeedMonitor; now?: Date },
): Promise<LogLostMatch[]> {
  const now = params.now ?? new Date();
  const cutoff = now.getTime() - params.silenceMs;
  const kinds = sql.join(
    LOG_ONLY_EVENT_KINDS.map((kind) => sql`${kind}`),
    sql`, `,
  );
  const candidates = await db.execute<{ id: string; server_id: string; at: Date | string }>(sql`
    SELECT m.id,
           m.server_id,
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
     WHERE m.ended_at IS NULL`);

  const closed: LogLostMatch[] = [];
  for (const candidate of candidates) {
    const { observedSince, lastLineAt } = params.feed.observation(candidate.server_id);
    if (now.getTime() - observedSince.getTime() < LOG_FEED_GRACE_MS) continue;
    const lastEvidenceAt = new Date(candidate.at).getTime();
    const lastSpokeAt = Math.max(lastEvidenceAt, lastLineAt?.getTime() ?? 0);
    if (lastSpokeAt >= cutoff) continue;

    const endedAt = new Date(lastSpokeAt).toISOString();
    const updated = await db.execute(sql`
      UPDATE matches
         SET ended_at = ${endedAt}::timestamptz,
             end_reason = 'log_lost',
             winner = NULL,
             duration_seconds = floor(extract(epoch FROM ${endedAt}::timestamptz - started_at))::int
       WHERE id = ${candidate.id} AND ended_at IS NULL
      RETURNING id`);
    if (updated.length > 0) closed.push({ matchId: candidate.id, serverId: candidate.server_id });
  }
  return closed;
}

export interface LogLostSweepDeps {
  /** Runs one sweep; production passes {@link closeLogLostMatches} bound to the database. */
  sweep: () => Promise<LogLostMatch[]>;
  log: SweepLogger;
  /** Called with the rounds a sweep closed, before it is logged. */
  onClosed: (closed: LogLostMatch[]) => void;
}

/**
 * Runs `sweep` now and every {@link LOG_LOST_SWEEP_INTERVAL_MS}, one at a time. The run at start
 * is a no-op for {@link closeLogLostMatches} (its grace period has not elapsed). A failing sweep is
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
