import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import Redis from 'ioredis';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { describeIfRedis } from '../../db/test/helpers/describe-if.js';
import { runStreamConsumer, type StreamConsumerOptions } from '../src/stream-consumer.js';

const RUN = randomUUID();
const GROUP = `test-group-${RUN}`;
const log = { warn: vi.fn(), error: vi.fn() };

/** Polling options for `vi.waitFor`: a real Redis offers nothing to await instead. */
const POLL = { timeout: 8_000, interval: 10 };

/** A stream entry's flat `[field, value, ...]` list as a map. */
function fieldMap(fields: string[]): Map<string, string> {
  const map = new Map<string, string>();
  for (let i = 0; i + 1 < fields.length; i += 2)
    map.set(fields[i] as string, fields[i + 1] as string);
  return map;
}

describeIfRedis('runStreamConsumer against Redis', () => {
  const url = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
  const redis = new Redis(url);
  const blocking = new Redis(url, { maxRetriesPerRequest: null });
  const keys: string[] = [];

  function streamKey(name: string): string {
    const key = `test:stream-consumer:${RUN}:${name}`;
    keys.push(key);
    return key;
  }

  async function groupExists(stream: string): Promise<boolean> {
    const groups = (await redis.xinfo('GROUPS', stream).catch(() => [])) as unknown[][];
    return groups.length === 1;
  }

  async function pendingCount(stream: string): Promise<number> {
    return ((await redis.xpending(stream, GROUP)) as [number])[0];
  }

  /** Starts a consumer; `stop` ends it and resolves once the loop exited. */
  function start(
    handle: (name: string) => Promise<void>,
    discoverStreams: () => Promise<string[]>,
    extra: Partial<StreamConsumerOptions<string>> = {},
  ) {
    let stopping = false;
    const loop = runStreamConsumer<string>({
      redis: blocking,
      log,
      group: GROUP,
      consumer: 'test-consumer',
      discoverStreams,
      parse: (_stream, fields) => fields[1] ?? null,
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

  beforeAll(async () => {
    await redis.ping();
  });

  afterAll(async () => {
    const markers = await redis.keys(`dedup:${GROUP}*`);
    await redis.del(...keys, ...markers);
    await blocking.quit();
    await redis.quit();
  });

  it('does not replay history at the first start, then delivers and acks new entries', async () => {
    const stream = streamKey('deliver');
    await redis.xadd(stream, '*', 'k', 'before');
    const seen: string[] = [];
    const consumer = start(
      async (name) => void seen.push(name),
      async () => [stream],
    );
    await vi.waitFor(async () => expect(await groupExists(stream)).toBe(true), POLL);
    await redis.xadd(stream, '*', 'k', 'after');
    await vi.waitFor(() => expect(seen).toHaveLength(1), POLL);
    await vi.waitFor(async () => expect(await pendingCount(stream)).toBe(0), POLL);
    await consumer.stop();

    expect(seen).toEqual(['after']);
  });

  it('delivers the first entry of a stream that appears while the consumer runs', async () => {
    const early = streamKey('early');
    const late = streamKey('late');
    await redis.xadd(early, '*', 'k', 'seed');
    let streams = [early];
    const seen: string[] = [];
    const consumer = start(
      async (name) => void seen.push(name),
      async () => streams,
      { streamRefreshMs: 30 },
    );
    await vi.waitFor(async () => expect(await groupExists(early)).toBe(true), POLL);
    await redis.xadd(late, '*', 'k', 'first-ever');
    streams = [early, late];
    await vi.waitFor(() => expect(seen).toContain('first-ever'), POLL);
    await consumer.stop();

    expect(seen).toEqual(['first-ever']);
  });

  it('keeps reading after a known stream is deleted and re-created (NOGROUP)', async () => {
    const stream = streamKey('nogroup');
    await redis.xadd(stream, '*', 'k', 'seed');
    const seen: string[] = [];
    const consumer = start(
      async (name) => void seen.push(name),
      async () => [stream],
    );
    await vi.waitFor(async () => expect(await groupExists(stream)).toBe(true), POLL);
    await redis.del(stream);
    await sleep(100);
    await redis.xadd(stream, '*', 'k', 'reborn');
    await vi.waitFor(() => expect(seen).toContain('reborn'), { ...POLL, timeout: 12_000 });
    await consumer.stop();

    expect(seen).toEqual(['reborn']);
  }, 15_000);

  it('retries an entry whose handler rejected once, after it idled long enough', async () => {
    const stream = streamKey('retry');
    await redis.xadd(stream, '*', 'k', 'seed');
    let attempts = 0;
    const consumer = start(
      async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('database down');
      },
      async () => [stream],
      { reclaimMinIdleMs: 50, reclaimIntervalMs: 50 },
    );
    await vi.waitFor(async () => expect(await groupExists(stream)).toBe(true), POLL);
    await redis.xadd(stream, '*', 'k', 'retry-me');
    await vi.waitFor(() => expect(attempts).toBeGreaterThanOrEqual(2), POLL);
    await vi.waitFor(async () => expect(await pendingCount(stream)).toBe(0), POLL);
    await consumer.stop();

    expect(attempts).toBe(2);
  });

  it('dead-letters an entry whose handler keeps rejecting instead of retrying it forever', async () => {
    const stream = streamKey('poison');
    const deadLetterStream = streamKey('poison-dlq');
    await redis.xadd(stream, '*', 'k', 'seed');
    let attempts = 0;
    const consumer = start(
      async () => {
        attempts += 1;
        throw new Error('poison payload');
      },
      async () => [stream],
      { reclaimMinIdleMs: 20, reclaimIntervalMs: 20, maxDeliveries: 3, deadLetterStream },
    );
    await vi.waitFor(async () => expect(await groupExists(stream)).toBe(true), POLL);
    const poisonId = (await redis.xadd(stream, '*', 'k', 'poison')) as string;
    // Entry ids are unique only per stream, so the record is matched on stream and id together.
    const deadLetterRecord = async () =>
      (await redis.xrange(deadLetterStream, '-', '+'))
        .map(([, fields]) => fieldMap(fields))
        .find((record) => record.get('stream') === stream && record.get('entry_id') === poisonId);
    // An entry not yet read is not pending either, so a zero pending count alone would hold
    // before the first delivery; the dead-letter record is the positive signal that it is done.
    await vi.waitFor(async () => expect(await deadLetterRecord()).toBeDefined(), POLL);
    await vi.waitFor(async () => expect(await pendingCount(stream)).toBe(0), POLL);
    await consumer.stop();

    expect(attempts).toBe(3);
    const dead = await deadLetterRecord();
    expect(dead?.get('deliveries')).toBe('3');
    expect(dead?.get('reason')).toBe('poison payload');
  });

  it('skips an entry whose dedup marker exists, and marks a fresh one after handling it', async () => {
    const stream = streamKey('dedupe');
    await redis.xadd(stream, '*', 'k', 'seed');
    const handled: string[] = [];
    const consumer = start(
      async (name) => void handled.push(name),
      async () => [stream],
      { dedupKey: (_entry, key, id) => `${key}:${id}` },
    );
    await vi.waitFor(async () => expect(await groupExists(stream)).toBe(true), POLL);

    // A marker means an earlier delivery handled the entry and only lost its ack.
    const replayedId = `${Date.now() + 1_000_000}-0`;
    await redis.set(`dedup:${GROUP}:${stream}:${replayedId}`, '1', 'EX', 60);
    await redis.xadd(stream, replayedId, 'k', 'replayed');
    const freshId = (await redis.xadd(stream, '*', 'k', 'fresh')) as string;
    await vi.waitFor(() => expect(handled).toContain('fresh'), POLL);
    await vi.waitFor(async () => expect(await pendingCount(stream)).toBe(0), POLL);
    await consumer.stop();

    expect(handled).toEqual(['fresh']);
    expect(await redis.exists(`dedup:${GROUP}:${stream}:${freshId}`)).toBe(1);
  });
});
