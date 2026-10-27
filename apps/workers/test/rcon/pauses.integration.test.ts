/**
 * The reconcile pass reads the operator pauses (#194) of every live server with one MGET. Against a
 * real Redis: a pause in force is returned, a missing, expired, hand-edited or foreign value is not,
 * and a deadline past the cap is clamped.
 */
import { randomUUID } from 'node:crypto';
import { RCON_PAUSE_MAX_MINUTES, rconPauseKey } from '@squad/shared-types';
import Redis from 'ioredis';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfRedis } from '../../../../packages/db/test/helpers/describe-if.js';
import { readRconPauses } from '../../src/rcon/pauses.js';

const REDIS_URL = process.env.REDIS_URL;

describeIfRedis('readRconPauses', () => {
  let redis: Redis;
  const ids = {
    paused: randomUUID(),
    expired: randomUUID(),
    garbage: randomUUID(),
    missing: randomUUID(),
    forever: randomUUID(),
  };
  const now = Date.now();

  function stored(until: number): string {
    return JSON.stringify({
      until,
      set_at: now,
      by_player_id: 'player-1',
      by_name: 'Operator',
      reason: null,
    });
  }

  beforeAll(async () => {
    redis = new Redis(REDIS_URL as string);
    await redis.set(rconPauseKey(ids.paused), stored(now + 60_000));
    await redis.set(rconPauseKey(ids.expired), stored(now - 1));
    await redis.set(rconPauseKey(ids.garbage), '{"until":"never"}');
    await redis.set(rconPauseKey(ids.forever), stored(now + 24 * 3_600_000));
  });

  afterAll(async () => {
    await redis.del(...Object.values(ids).map(rconPauseKey));
    await redis.quit();
  });

  it('returns only the pauses in force, keyed by server', async () => {
    const pauses = await readRconPauses(redis, Object.values(ids), now);

    expect([...pauses.keys()].sort()).toEqual([ids.paused, ids.forever].sort());
    expect(pauses.get(ids.paused)).toMatchObject({ until: now + 60_000, by_name: 'Operator' });
  });

  it('clamps a hand-edited deadline to the cap', async () => {
    const pauses = await readRconPauses(redis, [ids.forever], now);

    expect(pauses.get(ids.forever)?.until).toBe(now + RCON_PAUSE_MAX_MINUTES * 60_000);
  });

  it('asks Redis nothing for an empty list', async () => {
    expect((await readRconPauses(redis, [], now)).size).toBe(0);
  });
});
