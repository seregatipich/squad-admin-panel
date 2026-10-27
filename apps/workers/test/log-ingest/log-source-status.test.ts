import type Redis from 'ioredis';
import type { Logger } from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startLogSourceStatus } from '../../src/log-ingest/log-source-status.js';

// #175: the api reads log-source:status:<id> to tell a healthy but quiet source from a worker that
// is down, so the key must outlive its 600 s TTL while the tail is alive, however quiet it is.

const SERVER_ID = '0b9c1c1e-6a3b-4f5c-9a4d-0123456789ab';
const KEY = `log-source:status:${SERVER_ID}`;

function fakeRedis() {
  const store = new Map<string, { value: string; ttl: number }>();
  const redis = {
    set: vi.fn(async (key: string, value: string, _ex: 'EX', ttl: number) => {
      store.set(key, { value, ttl });
      return 'OK';
    }),
    del: vi.fn(async (key: string) => (store.delete(key) ? 1 : 0)),
  };
  return { redis: redis as unknown as Redis, store, set: redis.set, del: redis.del };
}

const log = { warn: vi.fn() } as unknown as Logger;

describe('log source status key', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-27T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('is rewritten while a connected tail receives no line, so it never reaches its 600 s TTL', async () => {
    const { redis, store, set } = fakeRedis();
    const writer = startLogSourceStatus(redis, SERVER_ID, null, log);
    writer.report({ state: 'connected', error: null, hostKeyFingerprint: 'SHA256:abc' });
    expect(set).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(10 * 60_000);

    // 20 refreshes in ten quiet minutes, each with the 600 s TTL again.
    expect(set.mock.calls.length).toBeGreaterThanOrEqual(20);
    const written = JSON.parse(store.get(KEY)?.value ?? '{}');
    expect(written).toMatchObject({ state: 'connected', error: null, lines: 0 });
    expect(Date.parse(written.ts)).toBe(Date.now());
    expect(store.get(KEY)?.ttl).toBe(600);
    writer.stop();
  });

  it('keeps reporting the error state and its reason on every refresh', async () => {
    const { redis, store } = fakeRedis();
    const writer = startLogSourceStatus(redis, SERVER_ID, null, log);
    writer.report({
      state: 'error',
      error: 'All configured authentication methods failed',
      hostKeyFingerprint: null,
    });

    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(JSON.parse(store.get(KEY)?.value ?? '{}')).toMatchObject({
      state: 'error',
      error: 'All configured authentication methods failed',
    });
    writer.stop();
  });

  it('counts lines and records when the last one was received, writing at most every 30 s', async () => {
    const { redis, store, set } = fakeRedis();
    const writer = startLogSourceStatus(redis, SERVER_ID, null, log);
    writer.report({ state: 'connected', error: null, hostKeyFingerprint: null });
    set.mockClear();

    await vi.advanceTimersByTimeAsync(1_000);
    writer.recordLine();
    writer.recordLine();
    expect(set).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(30_000);
    expect(JSON.parse(store.get(KEY)?.value ?? '{}')).toMatchObject({
      lines: 2,
      last_line_at: '2026-10-27T12:00:01.000Z',
    });
    writer.stop();
  });

  it('stops refreshing and deletes the key when the source is stopped', async () => {
    const { redis, store, set, del } = fakeRedis();
    const writer = startLogSourceStatus(redis, SERVER_ID, null, log);
    writer.report({ state: 'connected', error: null, hostKeyFingerprint: null });

    writer.stop();
    set.mockClear();
    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(del).toHaveBeenCalledWith(KEY);
    expect(set).not.toHaveBeenCalled();
    expect(store.has(KEY)).toBe(false);
  });
});
