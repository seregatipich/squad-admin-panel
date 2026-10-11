import type { DatabaseClient } from '@squad/db';
import { DEDUP_KEY } from '@squad/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { buildBansyncEnvelope, persistAndPublish } from '../src/events.js';

function fakeDb(): DatabaseClient {
  const insertChain = { values: () => ({ onConflictDoNothing: async () => undefined }) };
  return { insert: () => insertChain } as unknown as DatabaseClient;
}

/** A Redis double whose NX claims behave like the real `SET ... NX`. */
function fakeRedis(xadd: () => Promise<string>) {
  const keys = new Set<string>();
  return {
    keys,
    set: vi.fn(async (key: string) => {
      if (keys.has(key)) return null;
      keys.add(key);
      return 'OK' as const;
    }),
    del: vi.fn(async (key: string) => (keys.delete(key) ? 1 : 0)),
    xadd: vi.fn(xadd),
  };
}

describe('persistAndPublish producer-side dedup', () => {
  const envelope = buildBansyncEnvelope('bansync.failed', {
    source_id: 'source-1',
    error: 'HTTP 500',
    consecutive_failures: 1,
    duration_ms: 5,
  });

  it('releases the publish claim when XADD fails, so a retry publishes the envelope', async () => {
    const xadd = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('redis timeout'))
      .mockResolvedValueOnce('1-0');
    const redis = fakeRedis(xadd);

    await expect(persistAndPublish(fakeDb(), redis as never, envelope)).rejects.toThrow(
      'redis timeout',
    );
    expect(redis.keys.has(DEDUP_KEY('worker-ban-sync:v1', envelope.event_id))).toBe(false);

    await persistAndPublish(fakeDb(), redis as never, envelope);
    expect(xadd).toHaveBeenCalledTimes(2);
  });

  it('publishes an envelope only once across successful retries', async () => {
    const redis = fakeRedis(async () => '1-0');

    await persistAndPublish(fakeDb(), redis as never, envelope);
    await persistAndPublish(fakeDb(), redis as never, envelope);

    expect(redis.xadd).toHaveBeenCalledTimes(1);
    expect(redis.del).not.toHaveBeenCalled();
  });
});
