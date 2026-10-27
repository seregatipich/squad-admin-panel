import { LOG_SOURCE_STATUS_REFRESH_MS, LOG_SOURCE_STATUS_TTL_SECONDS } from '@squad/shared-config';
import { logSourceStatusKey } from '@squad/shared-types';
import type Redis from 'ioredis';
import type { Logger } from 'pino';

/** What the SSH tail reports about its session; the status key carries it to the api. */
interface TailStatus {
  state: 'connecting' | 'connected' | 'error';
  error: string | null;
  hostKeyFingerprint: string | null;
}

export interface LogSourceStatusWriter {
  /** Stores the state of the session (state change of the tail) and writes the key at once. */
  report(status: TailStatus): void;
  /** Counts a received line and rewrites the key when the last write is older than the refresh interval. */
  recordLine(): void;
  /** Stops the refresh timer and deletes the key, so a stopped source never shows a stale state. */
  stop(): void;
}

/**
 * Maintains `log-source:status:<serverId>` for one SSH log source. The key is rewritten on every
 * state change, at most every {@link LOG_SOURCE_STATUS_REFRESH_MS} while lines arrive, and by a
 * timer while the tail is alive: a connected tail that receives no line would otherwise let the key
 * (TTL {@link LOG_SOURCE_STATUS_TTL_SECONDS}) expire, which the api cannot tell from a worker that
 * is down. `last_line_at` is the time the worker received a line, not the line's own timestamp.
 *
 * @param redis - Connection the key is written through.
 * @param serverId - The server the source belongs to.
 * @param hostKeyFingerprint - The pinned host key reported until the tail reports its own.
 * @param log - Logger for failed writes.
 */
export function startLogSourceStatus(
  redis: Redis,
  serverId: string,
  hostKeyFingerprint: string | null,
  log: Logger,
): LogSourceStatusWriter {
  const statusKey = logSourceStatusKey(serverId);
  let lines = 0;
  let lastLineAt: string | null = null;
  let lastStatus: TailStatus = { state: 'connecting', error: null, hostKeyFingerprint };
  let lastWriteAt = 0;

  const write = () => {
    lastWriteAt = Date.now();
    redis
      .set(
        statusKey,
        JSON.stringify({
          state: lastStatus.state,
          ts: new Date().toISOString(),
          error: lastStatus.error,
          host_key_fingerprint: lastStatus.hostKeyFingerprint,
          lines,
          last_line_at: lastLineAt,
        }),
        'EX',
        LOG_SOURCE_STATUS_TTL_SECONDS,
      )
      .catch((err) => log.warn({ err: (err as Error).message }, 'log-source status write failed'));
  };
  const refreshTimer = setInterval(write, LOG_SOURCE_STATUS_REFRESH_MS);

  return {
    report(status) {
      lastStatus = status;
      write();
    },
    recordLine() {
      lines += 1;
      lastLineAt = new Date().toISOString();
      if (Date.now() - lastWriteAt > LOG_SOURCE_STATUS_REFRESH_MS) write();
    },
    stop() {
      clearInterval(refreshTimer);
      redis.del(statusKey).catch(() => undefined);
    },
  };
}
