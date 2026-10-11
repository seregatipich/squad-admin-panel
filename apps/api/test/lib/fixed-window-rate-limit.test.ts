import type Redis from 'ioredis';
import { describe, expect, it } from 'vitest';
import { hitFixedWindow } from '../../src/lib/fixed-window-rate-limit.js';

type ExecResult = [Error | null, unknown][] | null;

/**
 * An in-memory stand-in for the `MULTI` / `INCR` / `EXPIRE … NX` / `EXEC`
 * chain, recording the TTL each key was given.
 */
function fakeRedis(opts: { exec?: () => Promise<ExecResult>; throwOnMulti?: boolean } = {}) {
  const counters = new Map<string, number>();
  const ttls = new Map<string, number>();
  const expireCalls: Array<{ key: string; seconds: number; mode: string }> = [];
  const redis = {
    multi() {
      if (opts.throwOnMulti) throw new Error('redis down');
      const queued: Array<() => [Error | null, unknown]> = [];
      const chain = {
        incr(key: string) {
          queued.push(() => {
            const next = (counters.get(key) ?? 0) + 1;
            counters.set(key, next);
            return [null, next];
          });
          return chain;
        },
        expire(key: string, seconds: number, mode: string) {
          expireCalls.push({ key, seconds, mode });
          queued.push(() => {
            if (mode === 'NX' && ttls.has(key)) return [null, 0];
            ttls.set(key, seconds);
            return [null, 1];
          });
          return chain;
        },
        exec: opts.exec ?? (async () => queued.map((command) => command())),
      };
      return chain;
    },
  } as unknown as Pick<Redis, 'multi'>;
  return { redis, counters, ttls, expireCalls };
}

describe('hitFixedWindow', () => {
  it('allows up to max hits in a window and limits the next one', async () => {
    const { redis } = fakeRedis();
    const verdicts = [];
    for (let i = 0; i < 4; i++) verdicts.push(await hitFixedWindow(redis, 'k', 3, 60));
    expect(verdicts).toEqual(['allowed', 'allowed', 'allowed', 'limited']);
  });

  it('arms the TTL in the same MULTI as the increment, with NX so later hits never extend it', async () => {
    const { redis, ttls, expireCalls } = fakeRedis();
    await hitFixedWindow(redis, 'k', 3, 3600);
    await hitFixedWindow(redis, 'k', 3, 3600);
    expect(ttls.get('k')).toBe(3600);
    expect(expireCalls).toEqual([
      { key: 'k', seconds: 3600, mode: 'NX' },
      { key: 'k', seconds: 3600, mode: 'NX' },
    ]);
  });

  it('gives a counter that lacks a TTL one on its next hit', async () => {
    const { redis, counters, ttls } = fakeRedis();
    counters.set('k', 7);
    expect(await hitFixedWindow(redis, 'k', 3, 60)).toBe('limited');
    expect(ttls.get('k')).toBe(60);
  });

  it('fails closed when the client throws synchronously', async () => {
    const { redis } = fakeRedis({ throwOnMulti: true });
    expect(await hitFixedWindow(redis, 'k', 3, 60)).toBe('unavailable');
  });

  it('fails closed when EXEC rejects', async () => {
    const { redis } = fakeRedis({ exec: async () => Promise.reject(new Error('connection lost')) });
    expect(await hitFixedWindow(redis, 'k', 3, 60)).toBe('unavailable');
  });

  it('fails closed when the transaction was discarded', async () => {
    const { redis } = fakeRedis({ exec: async () => null });
    expect(await hitFixedWindow(redis, 'k', 3, 60)).toBe('unavailable');
  });

  it('fails closed when a queued command errored', async () => {
    const { redis } = fakeRedis({
      exec: async () => [
        [null, 1],
        [new Error('READONLY'), null],
      ],
    });
    expect(await hitFixedWindow(redis, 'k', 3, 60)).toBe('unavailable');
  });
});
