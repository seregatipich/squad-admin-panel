import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import Redis from 'ioredis';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { describeIfDbAndRedis } from '../../../../packages/db/test/helpers/describe-if.js';
import { runStreamConsumer, scanStreams } from '../src/stream-consumer.js';

const REDIS_URL = process.env.REDIS_URL;

const redis = new Redis(REDIS_URL ?? 'redis://127.0.0.1:6379/3', {
  maxRetriesPerRequest: null,
  lazyConnect: true,
});
const blocking = new Redis(REDIS_URL ?? 'redis://127.0.0.1:6379/3', {
  maxRetriesPerRequest: null,
  lazyConnect: true,
});

const RUN = randomUUID();
const keysToDelete: string[] = [];
const log = { warn: vi.fn(), error: vi.fn() };

function streamKey(name: string): string {
  const key = `test:stream-consumer:${RUN}:${name}`;
  keysToDelete.push(key);
  return key;
}

async function waitFor(probe: () => boolean | Promise<boolean>, ms = 6000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await probe())) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await sleep(20);
  }
}

beforeAll(async () => {
  if (!REDIS_URL) return;
  await redis.connect();
  await blocking.connect();
});

afterAll(async () => {
  if (!REDIS_URL) return;
  const dedup = await redis.keys(`dedup:test-group-${RUN}*`);
  await redis.del(...keysToDelete, ...dedup);
  await blocking.quit();
  await redis.quit();
});

/** Starts a consumer; the returned `stop` ends it and resolves once the loop exited. */
function start(
  stream: string,
  handle: (stream: string, id: string, fields: string[]) => Promise<void>,
  extra: Partial<Parameters<typeof runStreamConsumer>[0]> = {},
) {
  let stopping = false;
  const loop = runStreamConsumer({
    redis: blocking,
    log,
    group: `test-group-${RUN}`,
    consumer: 'test-consumer',
    discoverStreams: async () => [stream],
    handle,
    shouldStop: () => stopping,
    blockMs: 50,
    ...extra,
  });
  return {
    stop: async () => {
      stopping = true;
      await loop;
    },
  };
}

describeIfDbAndRedis('runStreamConsumer', () => {
  it('delivers entries added after the first discovery and acks them', async () => {
    const stream = streamKey('deliver');
    await redis.xadd(stream, '*', 'k', 'before');
    const seen: string[] = [];
    const consumer = start(stream, async (_s, _id, fields) => {
      seen.push(fields[1] as string);
    });
    await waitFor(async () => {
      const groups = (await redis.xinfo('GROUPS', stream)) as unknown[][];
      return groups.length === 1;
    });
    await redis.xadd(stream, '*', 'k', 'after');
    await waitFor(() => seen.length === 1);
    await consumer.stop();

    // A first start does not replay history.
    expect(seen).toEqual(['after']);
    expect(((await redis.xpending(stream, `test-group-${RUN}`)) as [number])[0]).toBe(0);
  });

  it('retries an entry whose handler rejected, after it idled long enough', async () => {
    const stream = streamKey('retry');
    await redis.xadd(stream, '*', 'k', 'seed');
    let attempts = 0;
    const consumer = start(
      stream,
      async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('database down');
      },
      { reclaimMinIdleMs: 50, reclaimIntervalMs: 50 },
    );
    await waitFor(async () => ((await redis.xinfo('GROUPS', stream)) as unknown[][]).length === 1);
    await redis.xadd(stream, '*', 'k', 'retry-me');
    await waitFor(() => attempts >= 2);
    await waitFor(
      async () => ((await redis.xpending(stream, `test-group-${RUN}`)) as [number])[0] === 0,
    );
    await consumer.stop();
    expect(attempts).toBe(2);
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ stream }),
      expect.stringContaining('left pending'),
    );
  });

  it('dead-letters an entry whose handler keeps rejecting instead of retrying it forever', async () => {
    const stream = streamKey('poison');
    await redis.xadd(stream, '*', 'k', 'seed');
    let attempts = 0;
    const consumer = start(
      stream,
      async () => {
        attempts += 1;
        throw new Error('poison payload');
      },
      { reclaimMinIdleMs: 20, reclaimIntervalMs: 20, maxDeliveries: 3 },
    );
    await waitFor(async () => ((await redis.xinfo('GROUPS', stream)) as unknown[][]).length === 1);
    const poisonId = (await redis.xadd(stream, '*', 'k', 'poison')) as string;
    await waitFor(
      async () => ((await redis.xpending(stream, `test-group-${RUN}`)) as [number])[0] === 0,
    );
    await sleep(150);
    await consumer.stop();

    expect(attempts).toBe(3);
    const dead = (await redis.xrevrange('events:dlq', '+', '-', 'COUNT', 200)).find(([, fields]) =>
      fields.includes(poisonId),
    );
    expect(dead?.[1]).toEqual(
      expect.arrayContaining(['stream', stream, 'reason', 'poison payload']),
    );
  });

  it('still retries a transiently failed entry queued behind a window of poison entries', async () => {
    const stream = streamKey('poison-window');
    await redis.xadd(stream, '*', 'k', 'seed');
    const handled: string[] = [];
    let flakyAttempts = 0;
    const consumer = start(
      stream,
      async (_s, _id, fields) => {
        const name = fields[1] as string;
        if (name.startsWith('poison')) throw new Error('poison payload');
        flakyAttempts += 1;
        if (flakyAttempts === 1) throw new Error('database down');
        handled.push(name);
      },
      { reclaimMinIdleMs: 20, reclaimIntervalMs: 20, reclaimBatchSize: 10, maxDeliveries: 1_000 },
    );
    await waitFor(async () => ((await redis.xinfo('GROUPS', stream)) as unknown[][]).length === 1);
    for (let i = 0; i < 60; i += 1) await redis.xadd(stream, '*', 'k', `poison-${i}`);
    await redis.xadd(stream, '*', 'k', 'flaky');
    await waitFor(() => handled.includes('flaky'));
    await consumer.stop();

    expect(handled).toEqual(['flaky']);
  });

  it('skips and acks an entry an earlier delivery already handled when dedupeByEntry is set', async () => {
    const stream = streamKey('dedupe');
    await redis.xadd(stream, '*', 'k', 'seed');
    const handled: string[] = [];
    const consumer = start(
      stream,
      async (_s, _id, fields) => {
        handled.push(fields[1] as string);
      },
      { dedupeByEntry: true },
    );
    await waitFor(async () => ((await redis.xinfo('GROUPS', stream)) as unknown[][]).length === 1);

    // An entry whose dedup key exists was fully handled by a delivery whose ack was lost.
    const replayedId = `${Date.now() + 1_000_000}-0`;
    await redis.set(`dedup:test-group-${RUN}:${stream}:${replayedId}`, '1', 'EX', 60);
    await redis.xadd(stream, replayedId, 'k', 'replayed');
    const freshId = (await redis.xadd(stream, '*', 'k', 'fresh')) as string;
    await waitFor(() => handled.includes('fresh'));
    await waitFor(
      async () => ((await redis.xpending(stream, `test-group-${RUN}`)) as [number])[0] === 0,
    );
    await consumer.stop();

    expect(handled).toEqual(['fresh']);
    expect(await redis.exists(`dedup:test-group-${RUN}:${stream}:${freshId}`)).toBe(1);
  });

  it('starts a stream first seen later at the beginning, so its first entry is delivered', async () => {
    const early = streamKey('early');
    const late = streamKey('late');
    await redis.xadd(early, '*', 'k', 'seed');
    let streams = [early];
    const seen: string[] = [];
    const consumer = start(
      early,
      async (_s, _id, fields) => {
        seen.push(fields[1] as string);
      },
      { discoverStreams: async () => streams, streamRefreshMs: 30 },
    );
    await waitFor(async () => ((await redis.xinfo('GROUPS', early)) as unknown[][]).length === 1);
    // `late` appears with an entry already in it, as a new server's first message does.
    await redis.xadd(late, '*', 'k', 'first-ever');
    streams = [early, late];
    await waitFor(() => seen.includes('first-ever'));
    await consumer.stop();
    expect(seen).toEqual(['first-ever']);
  });

  it('recovers from a stream deleted under it (NOGROUP)', async () => {
    const stream = streamKey('nogroup');
    await redis.xadd(stream, '*', 'k', 'seed');
    const seen: string[] = [];
    const consumer = start(stream, async (_s, _id, fields) => {
      seen.push(fields[1] as string);
    });
    await waitFor(async () => ((await redis.xinfo('GROUPS', stream)) as unknown[][]).length === 1);
    await redis.del(stream);
    await sleep(100);
    await redis.xadd(stream, '*', 'k', 'reborn');
    await waitFor(() => seen.includes('reborn'), 8000);
    await consumer.stop();
  }, 12_000);
});

describeIfDbAndRedis('runStreamConsumer iteration progress', () => {
  it('keeps reporting progress while the stream is empty: a blocking read that returns is progress', async () => {
    const stream = streamKey('idle-progress');
    await redis.xadd(stream, '*', 'k', 'seed');
    let iterations = 0;
    const consumer = start(stream, async () => undefined, {
      onIteration: () => {
        iterations += 1;
      },
    });
    await waitFor(() => iterations >= 3);
    const seen = iterations;
    await waitFor(() => iterations >= seen + 3);
    await consumer.stop();
  });

  it('reports progress while entries are handled and after a failed handler', async () => {
    const stream = streamKey('busy-progress');
    await redis.xadd(stream, '*', 'k', 'seed');
    let iterations = 0;
    let handled = 0;
    const consumer = start(
      stream,
      async () => {
        handled += 1;
        throw new Error('database down');
      },
      {
        onIteration: () => {
          iterations += 1;
        },
      },
    );
    await waitFor(async () => ((await redis.xinfo('GROUPS', stream)) as unknown[][]).length === 1);
    await redis.xadd(stream, '*', 'k', 'poison');
    await waitFor(() => handled >= 1);
    const afterFailure = iterations;
    await waitFor(() => iterations >= afterFailure + 2);
    await consumer.stop();
  });

  it('stops reporting progress while a handler never settles', async () => {
    const stream = streamKey('wedged-progress');
    await redis.xadd(stream, '*', 'k', 'seed');
    let iterations = 0;
    let entered = false;
    // The loop is stuck inside the handler and cannot be stopped; it ends with the test process.
    start(
      stream,
      () => {
        entered = true;
        return new Promise<void>(() => undefined);
      },
      {
        onIteration: () => {
          iterations += 1;
        },
      },
    );
    await waitFor(async () => ((await redis.xinfo('GROUPS', stream)) as unknown[][]).length === 1);
    await redis.xadd(stream, '*', 'k', 'wedge-me');
    await waitFor(() => entered);
    const atWedge = iterations;
    await sleep(400);
    expect(iterations).toBe(atWedge);
  });
});

describeIfDbAndRedis('scanStreams', () => {
  it('returns the keys the filter accepts', async () => {
    const a = streamKey('scan:a');
    const b = streamKey('scan:b:shadow');
    await redis.xadd(a, '*', 'k', '1');
    await redis.xadd(b, '*', 'k', '1');
    const found = await scanStreams(
      redis,
      `test:stream-consumer:${RUN}:scan:*`,
      (key) => !key.endsWith(':shadow'),
    );
    expect(found).toEqual([a]);
  });
});
