import type { FastifyInstance } from 'fastify';

/**
 * Read-through Redis cache for a JSON-serialisable result: returns the cached
 * value for `key`, otherwise computes it, stores it for `ttlSeconds` and
 * returns it.
 *
 * Redis is an optimisation only: a failed read or write is logged and the value
 * is computed (or returned) anyway, so a Redis outage costs speed, not
 * availability. Concurrent misses are not coalesced.
 *
 * @param app - The Fastify instance supplying `redis` and `log`.
 * @param key - Cache key; callers namespace and version it.
 * @param ttlSeconds - Lifetime of a stored value.
 * @param compute - Produces the value on a miss.
 * @returns The cached or freshly computed value.
 */
export async function readThroughJsonCache<T>(
  app: Pick<FastifyInstance, 'redis' | 'log'>,
  key: string,
  ttlSeconds: number,
  compute: () => Promise<T>,
): Promise<T> {
  try {
    const cached = await app.redis.get(key);
    if (cached) return JSON.parse(cached) as T;
  } catch (err) {
    app.log.warn({ err, key }, 'cache read failed');
  }

  const value = await compute();

  try {
    await app.redis.set(key, JSON.stringify(value), 'EX', ttlSeconds);
  } catch (err) {
    app.log.warn({ err, key }, 'cache write failed');
  }
  return value;
}
