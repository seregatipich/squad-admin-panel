import type Redis from 'ioredis';

/**
 * Outcome of counting one request against a fixed-window limit:
 * `unavailable` means Redis could not count it, and callers must refuse the
 * request rather than let it through uncounted.
 */
export type FixedWindowVerdict = 'allowed' | 'limited' | 'unavailable';

/**
 * Counts one hit on a Redis fixed-window counter for an anonymous or
 * low-trust endpoint whose limit `@fastify/rate-limit` cannot express (it is
 * not registered in the integration harness, and its store is in-process).
 *
 * `INCR` and `EXPIRE … NX` run in one `MULTI`, so the counter can never be
 * left without a TTL — a key without one would block its caller forever —
 * and `NX` keeps every later hit from extending the live window. A key that
 * already lacks a TTL (left behind by an older, non-atomic limiter) gets one
 * on its next hit.
 *
 * Fails closed: any Redis error yields `unavailable` instead of the request
 * slipping through uncounted while Redis is down.
 *
 * @param redis - Redis client.
 * @param key - Counter key, already scoped to the caller (IP, SteamID, …).
 * @param max - Hits allowed per window; hit `max + 1` is `limited`.
 * @param windowSeconds - Window length, counted from the window's first hit.
 * @returns Whether the request may proceed.
 */
export async function hitFixedWindow(
  redis: Pick<Redis, 'multi'>,
  key: string,
  max: number,
  windowSeconds: number,
): Promise<FixedWindowVerdict> {
  let results: [Error | null, unknown][] | null;
  try {
    results = await redis.multi().incr(key).expire(key, windowSeconds, 'NX').exec();
  } catch {
    return 'unavailable';
  }
  const [incremented, expired] = results ?? [];
  if (!incremented || incremented[0] || !expired || expired[0]) return 'unavailable';
  const hits = Number(incremented[1]);
  if (!Number.isFinite(hits)) return 'unavailable';
  return hits > max ? 'limited' : 'allowed';
}
