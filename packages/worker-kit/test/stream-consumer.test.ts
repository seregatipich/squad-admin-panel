import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_RECLAIM_MIN_IDLE_MS,
  runStreamConsumer,
  type StreamConsumerOptions,
} from '../src/stream-consumer.js';

type Entries = Array<[string, string[]]>;

/**
 * An in-memory stand-in for exactly the Redis calls the consumer makes. `reads` is served one
 * element per XREADGROUP call, `claims` one per XAUTOCLAIM call. Every call is recorded in
 * order in `calls`.
 */
function fakeRedis(opts: { reads?: Array<Entries | Error | null>; claims?: Entries[] } = {}) {
  const calls: string[] = [];
  const dedup = new Map<string, string>();
  const reads = [...(opts.reads ?? [])];
  const claims = [...(opts.claims ?? [])];
  return {
    calls,
    dedup,
    get: vi.fn(async (key: string) => {
      calls.push(`get:${key}`);
      return dedup.get(key) ?? null;
    }),
    set: vi.fn(async (key: string, value: string) => {
      calls.push(`set:${key}`);
      dedup.set(key, value);
      return 'OK';
    }),
    xack: vi.fn(async (stream: string, _group: string, id: string) => {
      calls.push(`xack:${stream}:${id}`);
      return 1;
    }),
    xgroup: vi.fn(async (...args: unknown[]) => {
      calls.push(`xgroup:${args[1]}:${args[3]}`);
      return 'OK';
    }),
    xautoclaim: vi.fn(async (stream: string, ..._rest: unknown[]) => {
      calls.push(`xautoclaim:${stream}`);
      return ['0-0', claims.shift() ?? [], []];
    }),
    xpending: vi.fn(async (_stream: string, _group: string, id: string) => [
      [id, 'dead-consumer', 31_000, 1],
    ]),
    xadd: vi.fn(async (...args: unknown[]) => {
      calls.push(`xadd:${args[0]}`);
      return '1-0';
    }),
    xreadgroup: vi.fn(async (..._args: unknown[]) => {
      calls.push('xreadgroup');
      const next = reads.shift() ?? null;
      if (next instanceof Error) throw next;
      return next ? [['events:global', next]] : null;
    }),
    scan: vi.fn(async () => ['0', ['events:server:a', 'events:server:a:shadow']]),
  };
}

type FakeRedis = ReturnType<typeof fakeRedis>;

const log = { warn: vi.fn(), error: vi.fn() };

/** Stops the loop after `iterations` checks of `shouldStop`. */
function stopAfter(iterations: number): () => boolean {
  let checks = 0;
  return () => checks++ >= iterations;
}

type Fields = string[];

function run(
  redis: FakeRedis,
  overrides: Partial<StreamConsumerOptions<string>> &
    Pick<StreamConsumerOptions<string>, 'shouldStop'>,
): Promise<void> {
  return runStreamConsumer<string>({
    // biome-ignore lint/suspicious/noExplicitAny: minimal fake redis matching only what the consumer calls
    redis: redis as any,
    log,
    group: 'g',
    consumer: 'c',
    blockMs: 1,
    discoverStreams: async () => ['events:global'],
    parse: (_stream: string, fields: Fields) => fields[1] ?? null,
    handle: async () => undefined,
    ...overrides,
  });
}

afterEach(() => {
  vi.useRealTimers();
  log.warn.mockReset();
  log.error.mockReset();
});

describe('runStreamConsumer entry handling', () => {
  it('runs the handler, then SETs the dedup marker, then XACKs', async () => {
    const redis = fakeRedis({ reads: [[['1-0', ['k', 'evt-1']]]] });
    const handle = vi.fn(async () => undefined);

    await run(redis, {
      handle,
      dedupKey: (entry) => entry,
      shouldStop: stopAfter(1),
    });

    expect(handle).toHaveBeenCalledWith('evt-1', 'events:global', '1-0');
    expect(redis.calls.indexOf('set:dedup:g:evt-1')).toBeGreaterThan(-1);
    expect(redis.calls.indexOf('xack:events:global:1-0')).toBeGreaterThan(
      redis.calls.indexOf('set:dedup:g:evt-1'),
    );
  });

  it('only acks an entry whose dedup marker already exists', async () => {
    const redis = fakeRedis({ reads: [[['1-0', ['k', 'evt-1']]]] });
    redis.dedup.set('dedup:g:evt-1', '1');
    const handle = vi.fn(async () => undefined);

    await run(redis, { handle, dedupKey: (entry) => entry, shouldStop: stopAfter(1) });

    expect(handle).not.toHaveBeenCalled();
    expect(redis.calls).toContain('xack:events:global:1-0');
  });

  it('skips the dedup marker for an entry without a key and for a consumer without dedupKey', async () => {
    const redis = fakeRedis({
      reads: [
        [
          ['1-0', ['k', 'a']],
          ['2-0', ['k', 'b']],
        ],
      ],
    });

    await run(redis, {
      dedupKey: (entry) => (entry === 'a' ? null : entry),
      shouldStop: stopAfter(1),
    });
    expect(redis.set).toHaveBeenCalledTimes(1);

    const plain = fakeRedis({ reads: [[['1-0', ['k', 'a']]]] });
    await run(plain, { shouldStop: stopAfter(1) });
    expect(plain.get).not.toHaveBeenCalled();
    expect(plain.set).not.toHaveBeenCalled();
    expect(plain.calls).toContain('xack:events:global:1-0');
  });

  it('keys the dedup marker on the stream and entry id when asked to', async () => {
    const redis = fakeRedis({ reads: [[['1-0', ['k', 'a']]]] });

    await run(redis, {
      dedupKey: (_entry, stream, id) => `${stream}:${id}`,
      shouldStop: stopAfter(1),
    });

    expect(redis.dedup.has('dedup:g:events:global:1-0')).toBe(true);
  });

  it('warns and acks an entry the parser rejects, without running the handler', async () => {
    const redis = fakeRedis({ reads: [[['1-0', ['other']]]] });
    const handle = vi.fn(async () => undefined);

    await run(redis, { handle, shouldStop: stopAfter(1) });

    expect(handle).not.toHaveBeenCalled();
    expect(redis.calls).toContain('xack:events:global:1-0');
    expect(log.warn).toHaveBeenCalledWith(
      { stream: 'events:global', id: '1-0', group: 'g' },
      expect.stringContaining('malformed'),
    );
  });

  it('leaves the entry pending, with an error log, when the handler rejects', async () => {
    const redis = fakeRedis({ reads: [[['1-0', ['k', 'evt-1']]]] });

    await run(redis, {
      handle: async () => {
        throw new Error('database unavailable');
      },
      dedupKey: (entry) => entry,
      shouldStop: stopAfter(1),
    });

    expect(redis.calls).not.toContain('xack:events:global:1-0');
    expect(redis.dedup.size).toBe(0);
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: 'database unavailable', stream: 'events:global', id: '1-0' }),
      expect.stringContaining('left pending'),
    );
  });

  it('leaves the entry pending, without an error, when the handler asks for a retry', async () => {
    const redis = fakeRedis({ reads: [[['1-0', ['k', 'evt-1']]]] });

    await run(redis, {
      handle: async () => 'retry',
      dedupKey: (entry) => entry,
      shouldStop: stopAfter(1),
    });

    expect(redis.calls).not.toContain('xack:events:global:1-0');
    expect(redis.dedup.size).toBe(0);
    expect(log.error).not.toHaveBeenCalled();
  });

  it('keeps reading when a read returns nothing', async () => {
    const redis = fakeRedis();

    await run(redis, { shouldStop: stopAfter(3) });

    expect(redis.xreadgroup).toHaveBeenCalledTimes(3);
  });
});

describe('runStreamConsumer reclaim sweep', () => {
  it('reclaims an entry a crashed consumer left pending and processes it', async () => {
    const redis = fakeRedis({ claims: [[['1-0', ['k', 'evt-1']]]] });
    const handle = vi.fn(async () => undefined);

    await run(redis, { handle, shouldStop: stopAfter(1) });

    expect(handle).toHaveBeenCalledTimes(1);
    expect(redis.calls).toContain('xack:events:global:1-0');
    expect(redis.xautoclaim).toHaveBeenCalledWith(
      'events:global',
      'g',
      'c',
      DEFAULT_RECLAIM_MIN_IDLE_MS,
      '0-0',
      'COUNT',
      50,
    );
  });

  it('passes the idle window, batch size and delivery limit through', async () => {
    const fields = ['k', 'evt-1'];
    const redis = fakeRedis({ claims: [[['1-0', fields]]] });
    redis.xpending.mockResolvedValueOnce([['1-0', 'dead-consumer', 31_000, 3]]);

    await run(redis, {
      handle: async () => {
        throw new Error('hook failed');
      },
      reclaimMinIdleMs: 5,
      reclaimBatchSize: 7,
      maxDeliveries: 3,
      shouldStop: stopAfter(1),
    });

    expect(redis.xautoclaim).toHaveBeenCalledWith('events:global', 'g', 'c', 5, '0-0', 'COUNT', 7);
    expect(redis.xadd).toHaveBeenCalledWith(
      'events:dlq',
      'MAXLEN',
      '~',
      expect.any(Number),
      '*',
      ...['stream', 'events:global', 'group', 'g', 'entry_id', '1-0'],
      ...['deliveries', '3', 'reason', 'hook failed', 'dead_lettered_at', expect.any(String)],
      ...['fields', JSON.stringify(fields)],
    );
    expect(redis.calls).toContain('xack:events:global:1-0');
  });

  it('dead-letters into the configured stream instead of events:dlq', async () => {
    const redis = fakeRedis({ claims: [[['1-0', ['k', 'evt-1']]]] });
    redis.xpending.mockResolvedValueOnce([['1-0', 'dead-consumer', 31_000, 3]]);

    await run(redis, {
      handle: async () => {
        throw new Error('hook failed');
      },
      maxDeliveries: 3,
      deadLetterStream: 'test:dlq',
      shouldStop: stopAfter(1),
    });

    expect(redis.calls).toContain('xadd:test:dlq');
    expect(redis.calls).not.toContain('xadd:events:dlq');
    expect(redis.calls).toContain('xack:events:global:1-0');
  });

  it('logs a failed XAUTOCLAIM and keeps reading', async () => {
    const redis = fakeRedis();
    redis.xautoclaim.mockRejectedValueOnce(new Error('connection reset'));

    await run(redis, { shouldStop: stopAfter(1) });

    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: 'connection reset', stream: 'events:global' }),
      'xautoclaim failed',
    );
    expect(redis.xreadgroup).toHaveBeenCalledTimes(1);
  });

  it('re-creates the group of a stream whose reclaim answered NOGROUP', async () => {
    const redis = fakeRedis();
    redis.xautoclaim.mockRejectedValueOnce(new Error('NOGROUP No such key or consumer group'));

    await run(redis, { shouldStop: stopAfter(2) });

    expect(redis.xgroup).toHaveBeenCalledTimes(2);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('scans for streams and reclaims once per interval, not on every poll', async () => {
    const redis = fakeRedis();
    const discoverStreams = vi.fn(async () => ['events:global']);
    let clock = 0;

    await run(redis, {
      shouldStop: stopAfter(5),
      discoverStreams,
      now: () => clock++,
      streamRefreshMs: 1_000,
      reclaimIntervalMs: 1_000,
    });

    expect(redis.xreadgroup).toHaveBeenCalledTimes(5);
    expect(discoverStreams).toHaveBeenCalledTimes(1);
    expect(redis.xautoclaim).toHaveBeenCalledTimes(1);
  });

  it('re-discovers once the refresh interval elapses', async () => {
    const redis = fakeRedis();
    const discoverStreams = vi.fn(async () => ['events:global']);
    let clock = 0;

    await run(redis, {
      shouldStop: stopAfter(3),
      discoverStreams,
      now: () => {
        clock += 1_000;
        return clock;
      },
      streamRefreshMs: 1_000,
    });

    expect(discoverStreams).toHaveBeenCalledTimes(3);
  });
});

describe('runStreamConsumer consumer groups', () => {
  /** Group start ids by stream, in creation order. */
  function startIds(redis: FakeRedis): Record<string, string> {
    const ids: Record<string, string> = {};
    for (const [, stream, , startId] of redis.xgroup.mock.calls as string[][]) {
      ids[stream as string] = startId as string;
    }
    return ids;
  }

  it('starts streams found by the first discovery at $, so history is not replayed', async () => {
    const redis = fakeRedis();

    await run(redis, { shouldStop: stopAfter(1) });

    expect(redis.xgroup).toHaveBeenCalledWith('CREATE', 'events:global', 'g', '$', 'MKSTREAM');
  });

  it('starts the boot streams at the configured id', async () => {
    const redis = fakeRedis();

    await run(redis, { bootStartId: '0', shouldStop: stopAfter(1) });

    expect(startIds(redis)).toEqual({ 'events:global': '0' });
  });

  // Regression: the "first discovery" flag stayed set while no stream existed, so the first
  // stream to appear later got a group at $ and the entries written before the next discovery
  // were skipped.
  it('starts a stream that appears after an empty first discovery at 0', async () => {
    const redis = fakeRedis();
    let discoveries = 0;

    await run(redis, {
      discoverStreams: async () => (++discoveries < 3 ? [] : ['events:server:late']),
      streamRefreshMs: 0,
      shouldStop: stopAfter(4),
    });

    expect(startIds(redis)).toEqual({ 'events:server:late': '0' });
  });

  it('starts only the streams that existed at boot at $, and later ones at 0', async () => {
    const redis = fakeRedis();
    let discoveries = 0;

    await run(redis, {
      discoverStreams: async () =>
        ++discoveries === 1 ? ['events:server:a'] : ['events:server:a', 'events:server:b'],
      streamRefreshMs: 0,
      shouldStop: stopAfter(3),
    });

    expect(startIds(redis)).toEqual({ 'events:server:a': '$', 'events:server:b': '0' });
  });

  it('keeps $ for a boot stream whose group creation failed the first time', async () => {
    const redis = fakeRedis();
    redis.xgroup.mockRejectedValueOnce(new Error('LOADING Redis is loading the dataset'));

    await run(redis, {
      discoverStreams: async () => ['events:server:a', 'events:server:b'],
      shouldStop: stopAfter(2),
    });

    expect(startIds(redis)).toEqual({ 'events:server:a': '$', 'events:server:b': '$' });
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ stream: 'events:server:a' }),
      expect.stringContaining('group creation failed'),
    );
  });

  it('re-creates every group after a NOGROUP read error', async () => {
    const redis = fakeRedis({ reads: [new Error('NOGROUP No such key or consumer group'), null] });
    vi.useFakeTimers();

    const loop = run(redis, { shouldStop: stopAfter(3) });
    await vi.advanceTimersByTimeAsync(1_000);
    await loop;

    expect(redis.xgroup).toHaveBeenCalledTimes(2);
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ group: 'g' }),
      'stream poll iteration failed',
    );
  });

  it('returns without a log or a pause when the read fails because shutdown closed the connection', async () => {
    const redis = fakeRedis({ reads: [new Error('Connection is closed.')] });
    let stopped = false;
    redis.xreadgroup.mockImplementationOnce(async () => {
      stopped = true;
      throw new Error('Connection is closed.');
    });

    await run(redis, { shouldStop: () => stopped });

    expect(log.error).not.toHaveBeenCalled();
  });

  it('keeps its groups after a read error that is not NOGROUP', async () => {
    const redis = fakeRedis({ reads: [new Error('connection reset'), null] });
    vi.useFakeTimers();

    const loop = run(redis, { shouldStop: stopAfter(3) });
    await vi.advanceTimersByTimeAsync(1_000);
    await loop;

    expect(redis.xgroup).toHaveBeenCalledTimes(1);
  });

  it('waits and tries again when no stream exists yet', async () => {
    const redis = fakeRedis();
    let discoveries = 0;

    await run(redis, {
      discoverStreams: async () => (++discoveries === 1 ? [] : ['events:global']),
      streamRefreshMs: 0,
      shouldStop: stopAfter(2),
    });

    expect(redis.xreadgroup).toHaveBeenCalledTimes(1);
  });
});

describe('runStreamConsumer discovery', () => {
  it('defaults to the live event streams, skipping sidecar shadow copies', async () => {
    const redis = fakeRedis();

    await run(redis, { discoverStreams: undefined, shouldStop: stopAfter(1) });

    expect(redis.xgroup.mock.calls.map((call) => call[1])).toEqual([
      'events:global',
      'events:server:a',
    ]);
  });

  it('pauses before retrying when discovery fails and no stream is known', async () => {
    const redis = fakeRedis();
    vi.useFakeTimers();

    const loop = run(redis, {
      discoverStreams: async () => {
        throw new Error('redis down');
      },
      shouldStop: stopAfter(1),
    });
    await vi.advanceTimersByTimeAsync(1_000);
    await loop;

    expect(redis.xreadgroup).not.toHaveBeenCalled();
    expect(log.error).toHaveBeenCalledWith(
      { err: 'redis down', group: 'g' },
      'stream discovery failed',
    );
  });

  it('keeps reading the previous stream set when a later discovery fails', async () => {
    const redis = fakeRedis();
    let discoveries = 0;

    await run(redis, {
      discoverStreams: async () => {
        if (++discoveries > 1) throw new Error('redis down');
        return ['events:global'];
      },
      streamRefreshMs: 0,
      shouldStop: stopAfter(2),
    });

    expect(redis.xreadgroup).toHaveBeenCalledTimes(2);
  });
});

describe('runStreamConsumer progress', () => {
  it('reports one iteration per pass, including passes whose read returned nothing', async () => {
    const redis = fakeRedis();
    const onIteration = vi.fn();

    await run(redis, { onIteration, shouldStop: stopAfter(3) });

    expect(onIteration).toHaveBeenCalledTimes(3);
  });

  it('waits for an asynchronous iteration hook before reading', async () => {
    const redis = fakeRedis();
    let hookDone = false;
    let hookFinishedBeforeRead = false;
    redis.xreadgroup.mockImplementation(async () => {
      hookFinishedBeforeRead = hookDone;
      return null;
    });

    await run(redis, {
      onIteration: async () => {
        await Promise.resolve();
        hookDone = true;
      },
      shouldStop: stopAfter(1),
    });

    expect(hookFinishedBeforeRead).toBe(true);
  });
});
