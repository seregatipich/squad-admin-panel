import type { DatabaseClient } from '@squad/db';
import type Redis from 'ioredis';
import { describe, expect, it } from 'vitest';
import { resolveSession, tokenIdFromToken } from '../src/lib/sessions.js';

/** In-memory stand-in for the three Redis commands the session cache uses. */
function fakeRedis(): { redis: Redis; keys: Map<string, string> } {
  const keys = new Map<string, string>();
  const redis = {
    get: async (key: string) => keys.get(key) ?? null,
    set: async (key: string, value: string) => {
      keys.set(key, value);
      return 'OK';
    },
    del: async (...names: string[]) => {
      for (const name of names) keys.delete(name);
      return names.length;
    },
  };
  return { redis: redis as unknown as Redis, keys };
}

describe('resolveSession racing a revocation', () => {
  it('does not leave a cache entry behind when the row is revoked after the cache-miss read', async () => {
    const token = 'revoke-race-token';
    const tokenId = tokenIdFromToken(token);
    const now = Date.now();
    const row = {
      id: tokenId,
      playerId: 'player-1',
      createdAt: new Date(now - 1_000),
      expiresAt: new Date(now + 60_000),
      lastActivityAt: new Date(now - 1_000),
      ip: null,
      userAgent: null,
      scope: 'panel',
    };
    // The first read sees the live row; the revocation lands right after it, so every later read
    // finds the row gone.
    let reads = 0;
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => (reads++ === 0 ? [row] : []) }),
        }),
      }),
    } as unknown as DatabaseClient;
    const { redis, keys } = fakeRedis();

    await resolveSession(db, redis, token);

    expect(keys.has(`session:${tokenId}`)).toBe(false);
    expect(await resolveSession(db, redis, token)).toBeNull();
  });
});
