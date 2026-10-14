import type { DiagEvent } from '@squad/diag';
import { Redis } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import { describeIfRedis } from '../../../../packages/db/test/helpers/describe-if.js';
import {
  createRedisMemoryWatch,
  parseRedisMemory,
  REDIS_MEMORY_REPEAT_MS,
} from '../../src/metrics-sampler/redis-memory.js';

const log = { warn: vi.fn() } as never;

function infoReply(used: number, max: number): string {
  return `# Memory\r\nused_memory:${used}\r\nused_memory_human:1M\r\nmaxmemory:${max}\r\nmaxmemory_policy:noeviction\r\n`;
}

function setup(replies: Array<string | Error>) {
  const events: DiagEvent[] = [];
  const info = vi.fn(async () => {
    const next = replies.shift();
    if (next instanceof Error) throw next;
    return next ?? '';
  });
  let clock = 0;
  const check = createRedisMemoryWatch({
    redis: { info } as never,
    diag: {
      async emit(event: DiagEvent) {
        events.push(event);
      },
    },
    log,
    now: () => clock,
  });
  const advance = (ms: number) => {
    clock += ms;
  };
  return { check, events, advance };
}

describe('parseRedisMemory', () => {
  it('reads used_memory and maxmemory', () => {
    expect(parseRedisMemory(infoReply(600, 1000))).toEqual({ usedBytes: 600, maxBytes: 1000 });
  });

  it('returns null when a field is missing', () => {
    expect(parseRedisMemory('# Memory\r\nused_memory:1\r\n')).toBeNull();
  });
});

describe('createRedisMemoryWatch', () => {
  it('stays quiet below 80% of maxmemory', async () => {
    const { check, events } = setup([infoReply(790, 1000)]);
    await check();
    expect(events).toEqual([]);
  });

  it('warns once at 80% and not again within the repeat window', async () => {
    const { check, events, advance } = setup([infoReply(800, 1000), infoReply(900, 1000)]);
    await check();
    advance(REDIS_MEMORY_REPEAT_MS - 1);
    await check();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: 'redis.memory.high',
      severity: 'warn',
      payload: { used_bytes: 800, max_bytes: 1000, ratio: 0.8 },
    });
  });

  it('repeats after the window and re-arms after usage drops', async () => {
    const { check, events, advance } = setup([
      infoReply(900, 1000),
      infoReply(900, 1000),
      infoReply(100, 1000),
      infoReply(900, 1000),
    ]);
    await check();
    advance(REDIS_MEMORY_REPEAT_MS);
    await check();
    expect(events).toHaveLength(2);
    await check();
    await check();
    expect(events).toHaveLength(3);
  });

  it('ignores a Redis without maxmemory', async () => {
    const { check, events } = setup([infoReply(5_000_000, 0)]);
    await check();
    expect(events).toEqual([]);
  });

  it('survives a failing INFO', async () => {
    const { check, events } = setup([new Error('connection refused')]);
    await expect(check()).resolves.toBeUndefined();
    expect(events).toEqual([]);
  });
});

describeIfRedis('createRedisMemoryWatch against a real Redis', () => {
  it('warns once the real maxmemory leaves less than 20% headroom', async () => {
    const redis = new Redis(process.env.REDIS_URL as string);
    const previousMax = ((await redis.config('GET', 'maxmemory')) as string[])[1] as string;
    const events: DiagEvent[] = [];
    const check = createRedisMemoryWatch({
      redis,
      diag: {
        async emit(event: DiagEvent) {
          events.push(event);
        },
      },
      log,
    });
    try {
      const used = parseRedisMemory(await redis.info('memory'))?.usedBytes as number;
      await redis.config('SET', 'maxmemory', String(used * 100));
      await check();
      expect(events).toEqual([]);

      await redis.config('SET', 'maxmemory', String(Math.ceil(used * 1.1)));
      await check();
      expect(events.map((event) => event.kind)).toEqual(['redis.memory.high']);
    } finally {
      await redis.config('SET', 'maxmemory', previousMax);
      redis.disconnect();
    }
  });
});
