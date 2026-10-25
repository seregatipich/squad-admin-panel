import type Redis from 'ioredis';

/** True while a depot update holds the `depot:updating` marker key. */
export async function isDepotUpdating(redis: Pick<Redis, 'get'>): Promise<boolean> {
  return (await redis.get('depot:updating')) !== null;
}
