import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { describeIfRedis } from '../../db/test/helpers/describe-if.js';
import {
  DEAD_LETTER_MAX_LEN,
  deadLetterEntry,
  OUTAGE_GRACE_MS,
  reclaimPendingEntries,
} from '../src/stream-reclaim.js';

const log = { warn: vi.fn(), error: vi.fn() };

describeIfRedis('reclaimPendingEntries against Redis', () => {
  const redis = new Redis(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379');
  const group = 'reclaim-test:v1';
  const consumer = 'c1';
  const keys: string[] = [];

  function freshKeys(): { stream: string; deadLetterStream: string } {
    const suffix = randomUUID();
    const stream = `test:reclaim:${suffix}`;
    const deadLetterStream = `test:reclaim:dlq:${suffix}`;
    keys.push(stream, deadLetterStream);
    return { stream, deadLetterStream };
  }

  /** Adds `count` entries and delivers them all once, leaving them pending like a failed handler. */
  async function addAndDeliver(stream: string, count: number, prefix = 'e'): Promise<string[]> {
    await redis.xgroup('CREATE', stream, group, '0', 'MKSTREAM').catch(() => undefined);
    const ids: string[] = [];
    for (let i = 0; i < count; i += 1) {
      ids.push((await redis.xadd(stream, '*', 'name', `${prefix}${i}`)) as string);
    }
    await redis.xreadgroup('GROUP', group, consumer, 'COUNT', count, 'STREAMS', stream, '>');
    return ids;
  }

  async function pendingCount(stream: string): Promise<number> {
    const summary = (await redis.xpending(stream, group)) as [number, ...unknown[]];
    return summary[0];
  }

  beforeAll(async () => {
    await redis.ping();
  });

  afterAll(async () => {
    await redis.del(...keys);
    await redis.quit();
  });

  it('dead-letters an always-throwing entry after maxDeliveries instead of retrying forever', async () => {
    const { stream, deadLetterStream } = freshKeys();
    const [id] = await addAndDeliver(stream, 1);
    const handle = vi.fn().mockRejectedValue(new Error('boom'));
    const opts = {
      stream,
      group,
      consumer,
      minIdleMs: 0,
      batchSize: 50,
      maxDeliveries: 5,
      deadLetterStream,
    };

    for (let sweep = 0; sweep < 20; sweep += 1) {
      await reclaimPendingEntries(redis, log, opts, handle);
    }

    // Delivery 1 was the initial read; each sweep is one more, so the handler saw deliveries 2..5.
    expect(handle).toHaveBeenCalledTimes(4);
    expect(await pendingCount(stream)).toBe(0);
    const dead = (await redis.xrange(deadLetterStream, '-', '+'))[0]?.[1] ?? [];
    const record = Object.fromEntries(
      Array.from({ length: dead.length / 2 }, (_, i) => [dead[2 * i], dead[2 * i + 1]]),
    );
    expect(record).toMatchObject({
      stream,
      group,
      entry_id: id,
      deliveries: '5',
      reason: 'boom',
    });
    expect(JSON.parse(record.fields as string)).toEqual(['name', 'e0']);
  });

  it('keeps every entry pending while all of them fail together (an outage), however many deliveries pass', async () => {
    const { stream, deadLetterStream } = freshKeys();
    await addAndDeliver(stream, 3);
    const handle = vi.fn().mockRejectedValue(new Error('connection terminated'));
    const opts = {
      stream,
      group,
      consumer,
      minIdleMs: 0,
      batchSize: 50,
      maxDeliveries: 3,
      deadLetterStream,
    };

    for (let sweep = 0; sweep < 6; sweep += 1) {
      await reclaimPendingEntries(redis, log, opts, handle);
    }

    expect(await pendingCount(stream)).toBe(3);
    expect(await redis.xlen(deadLetterStream)).toBe(0);
  });

  it('dead-letters a poison entry once other entries of the sweep succeed, and the outage entries after recovery', async () => {
    const { stream, deadLetterStream } = freshKeys();
    const [poisonId] = await addAndDeliver(stream, 1, 'poison');
    const healthyIds = await addAndDeliver(stream, 2, 'healthy');
    const handle = async (id: string): Promise<void> => {
      if (id === poisonId) throw new Error('poison');
      await redis.xack(stream, group, id);
    };
    const opts = {
      stream,
      group,
      consumer,
      minIdleMs: 0,
      batchSize: 50,
      maxDeliveries: 3,
      deadLetterStream,
    };

    for (let sweep = 0; sweep < 4; sweep += 1) {
      await reclaimPendingEntries(redis, log, opts, handle);
    }

    expect(healthyIds).toHaveLength(2);
    expect(await pendingCount(stream)).toBe(0);
    const dead = await redis.xrange(deadLetterStream, '-', '+');
    expect(dead).toHaveLength(1);
    expect(dead[0]?.[1]).toContain(poisonId);
  });

  it('dead-letters entries older than the outage grace even when they all fail together', async () => {
    const { stream, deadLetterStream } = freshKeys();
    await redis.xgroup('CREATE', stream, group, '0', 'MKSTREAM');
    const old = Date.now() - OUTAGE_GRACE_MS - 60_000;
    await redis.xadd(stream, `${old}-0`, 'name', 'old0');
    await redis.xadd(stream, `${old}-1`, 'name', 'old1');
    await redis.xreadgroup('GROUP', group, consumer, 'COUNT', 2, 'STREAMS', stream, '>');
    const handle = vi.fn().mockRejectedValue(new Error('still down'));

    for (let sweep = 0; sweep < 3; sweep += 1) {
      await reclaimPendingEntries(
        redis,
        log,
        {
          stream,
          group,
          consumer,
          minIdleMs: 0,
          batchSize: 50,
          maxDeliveries: 2,
          deadLetterStream,
        },
        handle,
      );
    }

    expect(await pendingCount(stream)).toBe(0);
    expect(await redis.xlen(deadLetterStream)).toBe(2);
  });

  it('still retries and processes a flaky entry behind a window of poison entries', async () => {
    const { stream, deadLetterStream } = freshKeys();
    const poisonIds = await addAndDeliver(stream, 60, 'poison');
    const [flakyId] = await addAndDeliver(stream, 1, 'flaky');
    const processed: string[] = [];
    const handle = async (id: string): Promise<void> => {
      if (poisonIds.includes(id)) throw new Error('poison');
      processed.push(id);
      await redis.xack(stream, group, id);
    };

    await reclaimPendingEntries(
      redis,
      log,
      {
        stream,
        group,
        consumer,
        minIdleMs: 0,
        batchSize: 50,
        maxDeliveries: 100,
        deadLetterStream,
      },
      handle,
    );

    expect(processed).toEqual([flakyId]);
    expect(await pendingCount(stream)).toBe(60);
  });

  it('dead-letters an entry already past the limit without another attempt', async () => {
    const { stream, deadLetterStream } = freshKeys();
    const id = (await addAndDeliver(stream, 1))[0] as string;
    // Each XCLAIM is one more delivery whose handler never reported back, like a crash loop.
    for (let i = 0; i < 5; i += 1) await redis.xclaim(stream, group, consumer, 0, id);
    const handle = vi.fn().mockRejectedValue(new Error('unreachable'));

    await reclaimPendingEntries(
      redis,
      log,
      { stream, group, consumer, minIdleMs: 0, batchSize: 50, maxDeliveries: 3, deadLetterStream },
      handle,
    );

    expect(handle).not.toHaveBeenCalled();
    expect(await pendingCount(stream)).toBe(0);
    const dead = (await redis.xrange(deadLetterStream, '-', '+'))[0]?.[1] ?? [];
    expect(dead).toContain('delivered 7 times without completing');
  });

  it('writes to events:dlq by default', async () => {
    // events:dlq is shared with every other suite on this Redis, so the test neither counts nor
    // deletes it: it finds its own record by the unique stream name and removes only that record.
    const { stream } = freshKeys();
    await deadLetterEntry(redis, log, {
      stream,
      group,
      id: '1-0',
      fields: [],
      deliveries: 10,
      reason: 'default stream',
    });
    const own = (await redis.xrevrange('events:dlq', '+', '-', 'COUNT', 200)).find(
      ([, fields]) => fields[0] === 'stream' && fields[1] === stream,
    );
    if (own) await redis.xdel('events:dlq', own[0]);
    expect(own?.[1]).toEqual(
      expect.arrayContaining(['entry_id', '1-0', 'reason', 'default stream']),
    );
  });

  it('rejects when the group does not exist so the caller can recreate it', async () => {
    const { stream, deadLetterStream } = freshKeys();
    await expect(
      reclaimPendingEntries(
        redis,
        log,
        { stream, group, consumer, minIdleMs: 0, batchSize: 10, deadLetterStream },
        vi.fn(),
      ),
    ).rejects.toThrow(/NOGROUP/);
  });
});

describe('deadLetterEntry', () => {
  it('bounds the dead-letter stream with an approximate MAXLEN', async () => {
    const redis = { xadd: vi.fn().mockResolvedValue('9-0'), xack: vi.fn().mockResolvedValue(1) };
    await deadLetterEntry(redis, log, {
      stream: 's',
      group: 'g',
      id: '1-0',
      fields: [],
      deliveries: 10,
      reason: 'x',
    });
    expect(redis.xadd.mock.calls[0]?.slice(0, 5)).toEqual([
      'events:dlq',
      'MAXLEN',
      '~',
      DEAD_LETTER_MAX_LEN,
      '*',
    ]);
    expect(redis.xack).toHaveBeenCalledWith('s', 'g', '1-0');
  });
});

describe('reclaimPendingEntries edge cases', () => {
  function fakeRedis(overrides: Record<string, unknown> = {}) {
    return {
      xautoclaim: vi.fn().mockResolvedValue(['0-0', [['1-0', ['k', 'v']]], []]),
      xpending: vi.fn().mockResolvedValue([['1-0', 'c', 10, 1]]),
      xadd: vi.fn().mockResolvedValue('9-0'),
      xack: vi.fn().mockResolvedValue(1),
      ...overrides,
    };
  }
  const opts = { stream: 's', group: 'g', consumer: 'c', minIdleMs: 0, batchSize: 10 };

  it('treats an entry that is no longer pending as a first delivery', async () => {
    const redis = fakeRedis({ xpending: vi.fn().mockResolvedValue([]) });
    const handle = vi.fn().mockResolvedValue(undefined);
    await reclaimPendingEntries(redis as never, log, opts, handle);
    expect(handle).toHaveBeenCalledWith('1-0', ['k', 'v']);
  });

  it('stops after maxPages when the cursor never reaches the end', async () => {
    const redis = fakeRedis({
      xautoclaim: vi.fn().mockResolvedValue(['5-0', [['1-0', ['k', 'v']]], []]),
    });
    const claimed = await reclaimPendingEntries(
      redis as never,
      log,
      { ...opts, maxPages: 3 },
      vi.fn().mockResolvedValue(undefined),
    );
    expect(claimed).toBe(3);
    expect(redis.xautoclaim).toHaveBeenLastCalledWith('s', 'g', 'c', 0, '5-0', 'COUNT', 10);
  });

  it('keeps the entry pending and logs when the dead-letter write itself fails', async () => {
    const redis = fakeRedis({
      xpending: vi.fn().mockResolvedValue([['1-0', 'c', 10, 10]]),
      xadd: vi.fn().mockRejectedValue(new Error('redis down')),
    });
    const errorLog = { warn: vi.fn(), error: vi.fn() };
    await reclaimPendingEntries(
      redis as never,
      errorLog,
      opts,
      vi.fn().mockRejectedValue(new Error('boom')),
    );
    expect(redis.xack).not.toHaveBeenCalled();
    expect(errorLog.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: 'redis down' }),
      'dead-lettering failed; entry stays pending',
    );
  });

  it('logs and moves on when taking back the delivery count during an outage fails', async () => {
    const now = Date.now();
    const ids = [`${now}-0`, `${now}-1`];
    const redis = fakeRedis({
      xautoclaim: vi.fn().mockResolvedValue(['0-0', ids.map((id) => [id, ['k', 'v']]), []]),
      xpending: vi.fn().mockResolvedValue(ids.map((id) => [id, 'c', 10, 10])),
      xclaim: vi.fn().mockRejectedValue(new Error('redis down')),
    });
    const errorLog = { warn: vi.fn(), error: vi.fn() };

    await reclaimPendingEntries(
      redis as never,
      errorLog,
      opts,
      vi.fn().mockRejectedValue(new Error('connection terminated')),
    );

    expect(redis.xadd).not.toHaveBeenCalled();
    expect(redis.xack).not.toHaveBeenCalled();
    for (const id of ids) {
      expect(errorLog.error).toHaveBeenCalledWith(
        expect.objectContaining({ err: 'redis down', id }),
        'holding the delivery count failed',
      );
    }
  });

  it('keeps retrying while the delivery count is below the limit', async () => {
    const redis = fakeRedis();
    await reclaimPendingEntries(
      redis as never,
      log,
      opts,
      vi.fn().mockRejectedValue(new Error('transient')),
    );
    expect(redis.xadd).not.toHaveBeenCalled();
    expect(redis.xack).not.toHaveBeenCalled();
  });
});
