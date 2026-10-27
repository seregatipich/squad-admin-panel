import { parseRconPause, type RconPause, rconPauseKey } from '@squad/shared-types';
import type Redis from 'ioredis';

/**
 * Reads the operator pauses (#194) of the given servers in one round trip.
 *
 * @param redis - Client of the Redis the API writes `rcon:pause:<server id>` to.
 * @param serverIds - Servers to look up.
 * @param now - Epoch milliseconds to judge expiry and the cap against.
 * @returns The pause in force per server; servers without one are absent.
 * @throws When Redis fails: the caller decides whether that means "no pause" (the reconcile pass
 *   resumes monitoring rather than stay off on a guess).
 */
export async function readRconPauses(
  redis: Pick<Redis, 'mget'>,
  serverIds: string[],
  now: number = Date.now(),
): Promise<Map<string, RconPause>> {
  const pauses = new Map<string, RconPause>();
  if (serverIds.length === 0) return pauses;
  const raws = await redis.mget(serverIds.map(rconPauseKey));
  serverIds.forEach((serverId, index) => {
    const pause = parseRconPause(raws[index], now);
    if (pause) pauses.set(serverId, pause);
  });
  return pauses;
}
