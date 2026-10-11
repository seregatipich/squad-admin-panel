import Redis from 'ioredis';
import type { Logger } from 'pino';

/** Lowest and highest reconnect delay before jitter. */
const RECONNECT_BASE_MS = 200;
const RECONNECT_CEILING_MS = 2_000;

/**
 * Delay before reconnect attempt `times` (1-based): exponential from 400 ms to a 2 s ceiling,
 * with the upper half randomised so every worker that lost Redis together does not reconnect in
 * lockstep.
 *
 * @param times - Number of the reconnect attempt, as ioredis passes it to `retryStrategy`.
 * @param random - Source of randomness in `[0, 1)`; injectable for tests.
 * @returns A delay between half of the exponential step and the full step, in milliseconds.
 */
export function redisReconnectDelayMs(times: number, random: () => number = Math.random): number {
  const step = Math.min(RECONNECT_CEILING_MS, RECONNECT_BASE_MS * 2 ** Math.min(times, 6));
  return Math.round(step / 2 + random() * (step / 2));
}

export interface WorkerRedisOptions {
  /**
   * ioredis `commandTimeout`: a command that gets no reply in this time fails instead of
   * hanging the worker through a Redis blip. ioredis applies it client-side, so it must exceed
   * the longest `XREADGROUP ... BLOCK` window of every command issued on the client (and of the
   * connections it `duplicate()`s); a worker without blocking reads uses 5 s.
   */
  commandTimeout: number;
  /** When given, connection errors and reconnects are logged through it. */
  log?: Pick<Logger, 'warn' | 'info'>;
}

/**
 * Opens a worker's Redis connection: unlimited retries per request (commands wait out a
 * reconnect, bounded by `commandTimeout`), a ready check, and {@link redisReconnectDelayMs}.
 *
 * Workers whose logger writes into Redis create the client first and attach the `error` and
 * `reconnecting` listeners once the logger exists, so `log` is optional.
 *
 * @param url - Redis connection URL.
 * @returns The client; the caller owns it and must `quit()` it.
 */
export function createWorkerRedis(url: string, opts: WorkerRedisOptions): Redis {
  const redis = new Redis(url, {
    maxRetriesPerRequest: null,
    commandTimeout: opts.commandTimeout,
    enableReadyCheck: true,
    retryStrategy: (times: number) => redisReconnectDelayMs(times),
  });
  const { log } = opts;
  if (log) {
    redis.on('error', (err: Error) => log.warn({ err: err.message }, 'redis error (will retry)'));
    redis.on('reconnecting', (delay: number) => log.info({ delay }, 'redis reconnecting'));
  }
  return redis;
}
