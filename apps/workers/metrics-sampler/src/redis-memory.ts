import type { Diag } from '@squad/diag';
import type Redis from 'ioredis';
import type { Logger } from 'pino';
import { COMPONENT } from './lifecycle.js';

/** Fraction of `maxmemory` at which the watch starts warning. */
export const REDIS_MEMORY_WARN_RATIO = 0.8;

/** While Redis stays above the threshold the warning repeats at most this often. */
export const REDIS_MEMORY_REPEAT_MS = 60 * 60_000;

export interface RedisMemory {
  usedBytes: number;
  maxBytes: number;
}

/**
 * Reads `used_memory` and `maxmemory` from an `INFO memory` reply. Returns
 * `null` when either field is missing. `maxBytes` is 0 when Redis has no limit.
 */
export function parseRedisMemory(info: string): RedisMemory | null {
  const field = (name: string): number | null => {
    const match = new RegExp(`^${name}:(\\d+)\\r?$`, 'm').exec(info);
    return match?.[1] === undefined ? null : Number(match[1]);
  };
  const usedBytes = field('used_memory');
  const maxBytes = field('maxmemory');
  if (usedBytes === null || maxBytes === null) return null;
  return { usedBytes, maxBytes };
}

export interface RedisMemoryWatchOpts {
  redis: Pick<Redis, 'info'>;
  diag: Pick<Diag, 'emit'>;
  log: Logger;
  now?: () => number;
}

/**
 * Returns a check that warns, through a `redis.memory.high` diag event, when
 * Redis `used_memory` reaches {@link REDIS_MEMORY_WARN_RATIO} of `maxmemory`.
 * The stack runs Redis with `noeviction`, so a full instance makes every
 * `XADD` fail instead of dropping old data. The warning fires on crossing the
 * threshold, repeats at most every {@link REDIS_MEMORY_REPEAT_MS} while it
 * stays crossed, and re-arms once usage drops back under it. A Redis without a
 * `maxmemory` limit is never reported.
 */
export function createRedisMemoryWatch(opts: RedisMemoryWatchOpts): () => Promise<void> {
  const { redis, diag, log } = opts;
  const now = opts.now ?? Date.now;
  let lastWarnedAt: number | null = null;

  return async () => {
    try {
      const memory = parseRedisMemory(await redis.info('memory'));
      if (!memory || memory.maxBytes === 0) return;
      const ratio = memory.usedBytes / memory.maxBytes;
      if (ratio < REDIS_MEMORY_WARN_RATIO) {
        lastWarnedAt = null;
        return;
      }
      if (lastWarnedAt !== null && now() - lastWarnedAt < REDIS_MEMORY_REPEAT_MS) return;
      lastWarnedAt = now();
      await diag.emit({
        component: COMPONENT,
        kind: 'redis.memory.high',
        severity: 'warn',
        message: `Redis uses ${(ratio * 100).toFixed(0)}% of maxmemory; writes fail once it is full`,
        payload: { used_bytes: memory.usedBytes, max_bytes: memory.maxBytes, ratio },
      });
    } catch (err) {
      log.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'redis memory check failed',
      );
    }
  };
}
