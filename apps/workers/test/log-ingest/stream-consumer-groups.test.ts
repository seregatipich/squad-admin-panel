import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import { runStreamConsumer } from '../../src/log-ingest/stream-consumer.js';

/**
 * Where the consumer group of each stream starts. Runs against a recording
 * Redis, so it needs no server; the Redis-backed behavior is in
 * stream-consumer.test.ts.
 */

const GROUP = 'test-group';

function recordingRedis() {
  return {
    xgroup: vi.fn().mockResolvedValue('OK'),
    xreadgroup: vi.fn(async () => {
      await sleep(5);
      return null;
    }),
    xautoclaim: vi.fn().mockResolvedValue(['0-0', [], []]),
  };
}

/** Group start ids by stream, in creation order. */
function startIds(redis: ReturnType<typeof recordingRedis>): Record<string, string> {
  const ids: Record<string, string> = {};
  for (const [, stream, , startId] of redis.xgroup.mock.calls as string[][]) {
    ids[stream as string] = startId as string;
  }
  return ids;
}

async function runUntil(
  redis: ReturnType<typeof recordingRedis>,
  discoverStreams: () => Promise<string[]>,
  done: () => boolean,
): Promise<void> {
  const loop = runStreamConsumer({
    redis: redis as never,
    log: { warn: vi.fn(), error: vi.fn() },
    group: GROUP,
    consumer: 'c',
    discoverStreams,
    handle: async () => undefined,
    shouldStop: done,
    blockMs: 5,
    streamRefreshMs: 0,
  });
  await loop;
}

describe('runStreamConsumer group start', () => {
  it('starts streams found by the first discovery at $, so history is not replayed', async () => {
    const redis = recordingRedis();
    let reads = 0;
    redis.xreadgroup.mockImplementation(async () => {
      reads += 1;
      await sleep(5);
      return null;
    });

    await runUntil(
      redis,
      async () => ['events:server:a'],
      () => reads >= 2,
    );

    expect(startIds(redis)).toEqual({ 'events:server:a': '$' });
  });

  // Regression: the "first discovery" flag stayed set while no stream existed,
  // so the first stream to appear later got a group at $ and the entries
  // written between its creation and the next discovery were skipped.
  it('starts a stream that appears after an empty first discovery at 0', async () => {
    const redis = recordingRedis();
    let discoveries = 0;
    let reads = 0;
    redis.xreadgroup.mockImplementation(async () => {
      reads += 1;
      await sleep(5);
      return null;
    });

    await runUntil(
      redis,
      async () => {
        discoveries += 1;
        return discoveries < 3 ? [] : ['events:server:late'];
      },
      () => reads >= 2,
    );

    expect(startIds(redis)).toEqual({ 'events:server:late': '0' });
  });

  it('starts only the streams that existed at boot at $, and later ones at 0', async () => {
    const redis = recordingRedis();
    let discoveries = 0;
    let reads = 0;
    redis.xreadgroup.mockImplementation(async () => {
      reads += 1;
      await sleep(5);
      return null;
    });

    await runUntil(
      redis,
      async () => {
        discoveries += 1;
        return discoveries === 1 ? ['events:server:a'] : ['events:server:a', 'events:server:b'];
      },
      () => reads >= 3,
    );

    expect(startIds(redis)).toEqual({ 'events:server:a': '$', 'events:server:b': '0' });
  });

  it('keeps $ for a boot stream whose group creation failed the first time', async () => {
    const redis = recordingRedis();
    let reads = 0;
    redis.xgroup.mockRejectedValueOnce(new Error('redis hiccup'));
    redis.xreadgroup.mockImplementation(async () => {
      reads += 1;
      await sleep(5);
      return null;
    });

    await runUntil(
      redis,
      async () => ['events:server:a', 'events:server:b'],
      () => reads >= 2,
    );

    expect(startIds(redis)).toEqual({ 'events:server:a': '$', 'events:server:b': '$' });
  });
});
