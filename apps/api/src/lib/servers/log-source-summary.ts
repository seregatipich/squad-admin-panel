import type { DatabaseClient } from '@squad/db';
import { serverLogSources } from '@squad/db/schema';
import { LOG_SOURCE_STALE_AFTER_MS } from '@squad/shared-config';
import {
  type LogSourceStatus,
  type LogSourceSummary,
  logSourceStatus,
  logSourceStatusKey,
} from '@squad/shared-types';
import { inArray } from 'drizzle-orm';
import type Redis from 'ioredis';
import { isExternalRuntime } from '../server-runtime.js';

/** Longest `error` text the summary carries; ssh2 messages can be long and name the game host. */
const MAX_ERROR_LENGTH = 200;

/** What {@link deriveLogSourceSummary} needs to know about one server. */
export interface LogSourceFacts {
  /** `servers.runtime`. */
  runtime: string | null;
  /** The server's `server_log_sources` row, reduced to the flag the state depends on. */
  source: { enabled: boolean } | null;
  /** The parsed `log-source:status:<id>` key; null when absent or unreadable. */
  status: LogSourceStatus | null;
  /** Players online from `rcon:status:<id>`; null when unknown. */
  playerCount: number | null;
  /** Current time in milliseconds. */
  now: number;
}

function truncate(text: string | null | undefined): string | null {
  if (!text) return null;
  return text.length > MAX_ERROR_LENGTH ? `${text.slice(0, MAX_ERROR_LENGTH - 1)}…` : text;
}

/**
 * Whether the feed of a connected source has gone quiet while the server has players. An empty or
 * seeding server legitimately logs little, so without players (or with an unknown count) a quiet
 * connected source is never stale.
 */
function isStale(status: LogSourceStatus, playerCount: number | null, now: number): boolean {
  if (playerCount === null || playerCount <= 0) return false;
  const lastLineAt = status.last_line_at ? Date.parse(status.last_line_at) : Number.NaN;
  if (Number.isNaN(lastLineAt)) return true;
  return now - lastLineAt > LOG_SOURCE_STALE_AFTER_MS;
}

/**
 * The log-source state of one server (#175), first matching rule wins: panel-hosted → `null`; no
 * row → `not_configured`; disabled → `disabled`; no status key → `no_report`; `error`, or
 * `connecting` with a reason → `error`; `connecting` → `connecting`; `connected` with players and
 * no line for {@link LOG_SOURCE_STALE_AFTER_MS} → `stale`; otherwise `connected`. Never carries the
 * host, user, path or key of the source.
 */
export function deriveLogSourceSummary(facts: LogSourceFacts): LogSourceSummary | null {
  const { runtime, source, status, playerCount, now } = facts;
  if (!isExternalRuntime(runtime)) return null;
  const summary = (
    state: LogSourceSummary['state'],
    error: string | null = null,
  ): LogSourceSummary => ({ state, last_line_at: status?.last_line_at ?? null, error });

  if (!source) return { state: 'not_configured', last_line_at: null, error: null };
  if (!source.enabled) return { state: 'disabled', last_line_at: null, error: null };
  if (!status) return { state: 'no_report', last_line_at: null, error: null };
  if (status.state === 'error' || (status.state === 'connecting' && status.error)) {
    return summary('error', truncate(status.error));
  }
  if (status.state === 'connecting') return summary('connecting');
  return summary(isStale(status, playerCount, now) ? 'stale' : 'connected');
}

function parseStatus(raw: string | null): LogSourceStatus | null {
  if (!raw) return null;
  try {
    const parsed = logSourceStatus.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Computes `log_source` for a batch of servers with one grouped query on `server_log_sources` and
 * one `MGET` of the status keys of the external ones, so the server list costs no per-server
 * lookups.
 *
 * @param db - Database client.
 * @param redis - Redis connection holding the `log-source:status:<id>` keys.
 * @param servers - The servers with their runtime and, when known, their online player count.
 * @returns A summary per server id (`null` for panel-hosted servers).
 */
export async function readLogSourceSummaries(
  db: DatabaseClient,
  redis: Redis,
  servers: Array<{ id: string; runtime: string | null; playerCount: number | null }>,
): Promise<Map<string, LogSourceSummary | null>> {
  const external = servers.filter((server) => isExternalRuntime(server.runtime));
  const summaries = new Map<string, LogSourceSummary | null>(
    servers.map((server) => [server.id, null]),
  );
  if (external.length === 0) return summaries;

  const [rows, rawStatuses] = await Promise.all([
    db
      .select({ serverId: serverLogSources.serverId, enabled: serverLogSources.enabled })
      .from(serverLogSources)
      .where(
        inArray(
          serverLogSources.serverId,
          external.map((server) => server.id),
        ),
      ),
    redis.mget(external.map((server) => logSourceStatusKey(server.id))),
  ]);
  const enabledByServer = new Map(rows.map((row) => [row.serverId, row.enabled]));
  const now = Date.now();
  external.forEach((server, index) => {
    const enabled = enabledByServer.get(server.id);
    summaries.set(
      server.id,
      deriveLogSourceSummary({
        runtime: server.runtime,
        source: enabled === undefined ? null : { enabled },
        status: parseStatus(rawStatuses[index] ?? null),
        playerCount: server.playerCount,
        now,
      }),
    );
  });
  return summaries;
}
