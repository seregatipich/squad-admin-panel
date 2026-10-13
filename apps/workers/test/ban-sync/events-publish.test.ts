import type { DatabaseClient } from '@squad/db';
import { DEDUP_KEY } from '@squad/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { buildBansyncEnvelope, persistAndPublish } from '../../src/ban-sync/events.js';

function fakeDb(): DatabaseClient {
  const insertChain = {
    values: () => ({ onConflictDoNothing: () => ({ returning: async () => [] }) }),
  };
  return { insert: () => insertChain } as unknown as DatabaseClient;
}

/**
 * A Redis double with real key semantics. `del` always fails: the producer-side
 * dedup must not depend on releasing a claim, because during a Redis blip the
 * release fails together with the XADD.
 */
function fakeRedis(xadd: (...args: unknown[]) => Promise<string>) {
  const keys = new Set<string>();
  return {
    keys,
    exists: vi.fn(async (key: string) => (keys.has(key) ? 1 : 0)),
    set: vi.fn(async (key: string) => {
      keys.add(key);
      return 'OK' as const;
    }),
    del: vi.fn(async () => {
      throw new Error('redis down');
    }),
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
  const dedupKey = DEDUP_KEY('worker-ban-sync:v1', envelope.event_id);

  // regression: the claim used to be taken with SET NX before the XADD and
  // released with DEL on failure; when Redis was down the DEL failed too, the
  // claim survived and every retry of the envelope was skipped for good.
  it('loses nothing when XADD and the claim release both fail: the retry publishes', async () => {
    const xadd = vi
      .fn<(...args: unknown[]) => Promise<string>>()
      .mockRejectedValueOnce(new Error('redis timeout'))
      .mockResolvedValueOnce('1-0');
    const redis = fakeRedis(xadd);

    await expect(persistAndPublish(fakeDb(), redis as never, envelope)).rejects.toThrow(
      'redis timeout',
    );
    expect(redis.keys.has(dedupKey)).toBe(false);

    await persistAndPublish(fakeDb(), redis as never, envelope);
    expect(xadd).toHaveBeenCalledTimes(2);
    expect(redis.keys.has(dedupKey)).toBe(true);
  });

  it('publishes an envelope only once across successful retries', async () => {
    const redis = fakeRedis(async () => '1-0');

    await persistAndPublish(fakeDb(), redis as never, envelope);
    await persistAndPublish(fakeDb(), redis as never, envelope);

    expect(redis.xadd).toHaveBeenCalledTimes(1);
    expect(redis.del).not.toHaveBeenCalled();
  });

  it('publishes to events:global', async () => {
    const redis = fakeRedis(async () => '1-0');

    await persistAndPublish(fakeDb(), redis as never, envelope);

    expect(redis.xadd.mock.calls[0]?.[0]).toBe('events:global');
  });
});
