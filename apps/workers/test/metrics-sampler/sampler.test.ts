import { CONTAINER_METRICS_MAXLEN, CONTAINER_METRICS_TTL_SECONDS } from '@squad/shared-config';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  collectContainerMetrics,
  getRunningServerIds,
  runSampler,
} from '../../src/metrics-sampler/sampler.js';

interface XaddCall {
  stream: string;
  entries: Array<[string, string]>;
}

function makeRedis(getResponses?: Record<string, string | null>): {
  calls: XaddCall[];
  xadd: (...a: unknown[]) => Promise<string>;
  mget: (...keys: string[]) => Promise<Array<string | null>>;
  mgetCalls: string[][];
  expire: (key: string, seconds: number) => Promise<number>;
  expireCalls: Array<[string, number]>;
} {
  const mgetCalls: string[][] = [];
  const expireCalls: Array<[string, number]> = [];
  const calls: XaddCall[] = [];
  return {
    calls,
    mgetCalls,
    expireCalls,
    expire: async (key: string, seconds: number) => {
      expireCalls.push([key, seconds]);
      return 1;
    },
    xadd: async (...args: unknown[]) => {
      const [stream] = args as [string, ...unknown[]];
      const tail = (args as unknown[]).slice(5);
      const entries: Array<[string, string]> = [];
      for (let i = 0; i < tail.length; i += 2) {
        entries.push([String(tail[i]), String(tail[i + 1])]);
      }
      calls.push({ stream: String(stream), entries });
      return '0-0';
    },
    mget: async (...keys: string[]) => {
      mgetCalls.push(keys);
      return keys.map((key) => getResponses?.[key] ?? null);
    },
  };
}

describe('runSampler', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('XADDs one packed sample per tick to host:metrics', async () => {
    const redis = makeRedis();
    const bridgeMetrics = vi.fn(async () => ({
      cpu_percent: 50,
      ram_used_bytes: 100,
      ram_total_bytes: 200,
      disk_used_bytes: 100,
      disk_total_bytes: 1000,
      net_rx_bytes_per_sec: 10,
      net_tx_bytes_per_sec: 20,
      load_avg_1m: 0.5,
      load_avg_5m: 0.6,
      load_avg_15m: 0.7,
      sampled_at: '2026-04-25T00:00:00Z',
    }));
    const stop = runSampler({
      bridge: { hostMetrics: bridgeMetrics } as never,
      redis: redis as never,
      log: { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} } as never,
      intervalMs: 100,
    });
    await vi.advanceTimersByTimeAsync(305);
    stop();
    expect(bridgeMetrics).toHaveBeenCalled();
    expect(redis.calls.length).toBeGreaterThanOrEqual(3);
    expect(redis.calls[0]!.stream).toBe('host:metrics');
    const vEntry = redis.calls[0]!.entries.find(([k]) => k === 'v');
    expect(vEntry).toBeDefined();
    expect(JSON.parse(vEntry?.[1]!)).toEqual([5000, 100, 100, 10, 20, 50, 60, 70]);
  });

  it('reports every finished pass, even a failed one, and nothing while a pass is wedged', async () => {
    const log = { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} } as never;
    const onTickSettled = vi.fn();
    const failing = runSampler({
      bridge: { hostMetrics: vi.fn(async () => Promise.reject(new Error('bridge down'))) } as never,
      redis: makeRedis() as never,
      log,
      intervalMs: 100,
      onTickSettled,
    });
    await vi.advanceTimersByTimeAsync(305);
    failing();
    expect(onTickSettled).toHaveBeenCalledTimes(4);

    const wedgedSettled = vi.fn();
    const wedged = runSampler({
      bridge: { hostMetrics: vi.fn(() => new Promise(() => undefined)) } as never,
      redis: makeRedis() as never,
      log,
      intervalMs: 100,
      onTickSettled: wedgedSettled,
    });
    await vi.advanceTimersByTimeAsync(1_000);
    wedged();
    expect(wedgedSettled).not.toHaveBeenCalled();
  });

  it('runs the Redis memory check on the first tick and then every 4th tick', async () => {
    const checkRedisMemory = vi.fn(async () => {});
    const stop = runSampler({
      bridge: { hostMetrics: vi.fn(async () => ({})) } as never,
      redis: makeRedis() as never,
      log: { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} } as never,
      intervalMs: 100,
      checkRedisMemory,
    });
    await vi.advanceTimersByTimeAsync(905);
    stop();
    // ticks 1..10 -> checks on ticks 1, 5, 9
    expect(checkRedisMemory).toHaveBeenCalledTimes(3);
  });

  it('logs a failing Redis memory check and keeps ticking', async () => {
    const checkRedisMemory = vi.fn(async () => {
      throw new Error('redis memory probe failed');
    });
    const warn = vi.fn();
    const stop = runSampler({
      bridge: { hostMetrics: vi.fn(async () => ({})) } as never,
      redis: makeRedis() as never,
      log: { info: () => {}, warn, debug: () => {}, error: () => {} } as never,
      intervalMs: 100,
      checkRedisMemory,
    });
    await vi.advanceTimersByTimeAsync(505);
    stop();
    expect(checkRedisMemory).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith(
      { err: 'redis memory probe failed' },
      'redis memory check failed: redis memory probe failed',
    );
  });

  it('continues sampling after a bridge error', async () => {
    const redis = makeRedis();
    let calls = 0;
    const bridgeMetrics = vi.fn(async () => {
      calls++;
      if (calls === 1) throw new Error('bridge down');
      return {
        cpu_percent: 1,
        ram_used_bytes: 1,
        ram_total_bytes: 2,
        disk_used_bytes: 1,
        disk_total_bytes: 2,
        net_rx_bytes_per_sec: 0,
        net_tx_bytes_per_sec: 0,
        load_avg_1m: 0,
        load_avg_5m: 0,
        load_avg_15m: 0,
        sampled_at: '2026-04-25T00:00:00Z',
      };
    });
    const stop = runSampler({
      bridge: { hostMetrics: bridgeMetrics } as never,
      redis: redis as never,
      log: { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} } as never,
      intervalMs: 100,
    });
    await vi.advanceTimersByTimeAsync(305);
    stop();
    expect(redis.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('skips a tick while the previous one is still running', async () => {
    const redis = makeRedis();
    const bridgeMetrics = vi.fn(() => new Promise<never>(() => {}));
    const stop = runSampler({
      bridge: { hostMetrics: bridgeMetrics } as never,
      redis: redis as never,
      log: { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} } as never,
      intervalMs: 100,
    });
    await vi.advanceTimersByTimeAsync(505);
    stop();
    expect(bridgeMetrics).toHaveBeenCalledTimes(1);
  });
});

describe('getRunningServerIds', () => {
  function makeScanRedis(data: Record<string, string>) {
    const keys = Object.keys(data);
    const mgetCalls: string[][] = [];
    return {
      scan: async (cursor: string | number, ..._args: unknown[]): Promise<[string, string[]]> => {
        // Return all keys on first call, then '0' cursor to stop
        if (String(cursor) === '0') return ['0', keys];
        return ['0', []];
      },
      mget: async (...keys: string[]): Promise<Array<string | null>> => {
        mgetCalls.push(keys);
        return keys.map((key) => data[key] ?? null);
      },
      mgetCalls,
    };
  }

  it('returns IDs for connected/connecting servers', async () => {
    const redis = makeScanRedis({
      'rcon:status:aaa': JSON.stringify({ state: 'connected' }),
      'rcon:status:bbb': JSON.stringify({ state: 'connecting' }),
    });
    const ids = await getRunningServerIds(redis as never);
    expect(ids.sort()).toEqual(['aaa', 'bbb']);
  });

  it('skips servers with other states', async () => {
    const redis = makeScanRedis({
      'rcon:status:aaa': JSON.stringify({ state: 'connected' }),
      'rcon:status:bbb': JSON.stringify({ state: 'not_polled' }),
      'rcon:status:ccc': JSON.stringify({ state: 'disconnected' }),
    });
    const ids = await getRunningServerIds(redis as never);
    expect(ids).toEqual(['aaa']);
  });

  it('reads every key of a scan page with a single MGET', async () => {
    const redis = makeScanRedis({
      'rcon:status:aaa': JSON.stringify({ state: 'connected' }),
      'rcon:status:bbb': JSON.stringify({ state: 'connecting' }),
      'rcon:status:ccc': JSON.stringify({ state: 'disconnected' }),
    });
    await getRunningServerIds(redis as never);
    expect(redis.mgetCalls).toEqual([['rcon:status:aaa', 'rcon:status:bbb', 'rcon:status:ccc']]);
  });

  it('skips JSON values that are not objects', async () => {
    const redis = makeScanRedis({
      'rcon:status:aaa': 'null',
      'rcon:status:bbb': '42',
      'rcon:status:ccc': JSON.stringify({ state: 'connected' }),
    });
    expect(await getRunningServerIds(redis as never)).toEqual(['ccc']);
  });

  it('handles empty keys result', async () => {
    const redis = makeScanRedis({});
    const ids = await getRunningServerIds(redis as never);
    expect(ids).toEqual([]);
  });

  it('skips malformed JSON values', async () => {
    const redis = makeScanRedis({
      'rcon:status:aaa': '{bad json',
      'rcon:status:bbb': JSON.stringify({ state: 'connected' }),
    });
    const ids = await getRunningServerIds(redis as never);
    expect(ids).toEqual(['bbb']);
  });
});

describe('collectContainerMetrics', () => {
  const log = { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} } as never;

  const sampleOf = (serverId: string, overrides: Record<string, unknown> = {}) => ({
    name: `squad-${serverId}`,
    found: true,
    cpu_percent: 12.5,
    mem_used_bytes: 1_000_000,
    mem_limit_bytes: 4_000_000,
    mem_percent: 25.0,
    pids: 10,
    sampled_at: '2026-04-25T00:00:00Z',
    ...overrides,
  });

  /** A fake bridge whose batch call answers with `sampleOf` for every requested name. */
  const batchBridge = () => ({
    containerStatsBatch: vi.fn(async ({ names }: { names: string[] }) => ({
      stats: names.map((name) => sampleOf(name.slice('squad-'.length))),
    })),
  });

  const writtenValue = (call: XaddCall | undefined) => {
    if (!call) throw new Error('expected an XADD call');
    return JSON.parse(call.entries.find(([k]) => k === 'v')?.[1] ?? '');
  };

  it('samples all servers with ONE batched bridge call and writes each stream', async () => {
    const redis = makeRedis();
    const bridge = batchBridge();
    await collectContainerMetrics(bridge as never, redis as never, ['s1', 's2', 's3'], log);
    expect(bridge.containerStatsBatch).toHaveBeenCalledTimes(1);
    expect(bridge.containerStatsBatch).toHaveBeenCalledWith({
      names: ['squad-s1', 'squad-s2', 'squad-s3'],
    });
    expect(redis.calls.map((c) => c.stream)).toEqual([
      'container:metrics:s1',
      'container:metrics:s2',
      'container:metrics:s3',
    ]);
    const parsed = writtenValue(redis.calls[0]);
    expect(parsed.cpu_percent).toBe(12.5);
    expect(parsed.mem_limit_bytes).toBe(4_000_000);
  });

  it('splits a pass over many servers into batches of at most 64', async () => {
    const redis = makeRedis();
    const bridge = batchBridge();
    const ids = Array.from({ length: 130 }, (_, i) => `s${i}`);
    await collectContainerMetrics(bridge as never, redis as never, ids, log);
    expect(bridge.containerStatsBatch.mock.calls.map(([arg]) => arg.names.length)).toEqual([
      64, 64, 2,
    ]);
    expect(redis.calls).toHaveLength(130);
  });

  it('skips servers whose container is not found', async () => {
    const redis = makeRedis();
    const bridge = {
      containerStatsBatch: vi.fn(async () => ({
        stats: [sampleOf('s1', { found: false }), sampleOf('s2')],
      })),
    };
    await collectContainerMetrics(bridge as never, redis as never, ['s1', 's2'], log);
    expect(redis.calls.map((c) => c.stream)).toEqual(['container:metrics:s2']);
  });

  it('writes nothing and does not throw when the batch call fails', async () => {
    const redis = makeRedis();
    const bridge = {
      containerStatsBatch: vi.fn(async () => {
        throw new Error('boom');
      }),
    };
    await expect(
      collectContainerMetrics(bridge as never, redis as never, ['s1', 's2'], log),
    ).resolves.toBeUndefined();
    expect(redis.calls).toHaveLength(0);
  });

  it('keeps going with the next batch when one batch fails', async () => {
    const redis = makeRedis();
    let call = 0;
    const bridge = {
      containerStatsBatch: vi.fn(async ({ names }: { names: string[] }) => {
        call++;
        if (call === 1) throw new Error('boom');
        return { stats: names.map((name) => sampleOf(name.slice('squad-'.length))) };
      }),
    };
    const ids = Array.from({ length: 65 }, (_, i) => `s${i}`);
    await collectContainerMetrics(bridge as never, redis as never, ids, log);
    expect(redis.calls.map((c) => c.stream)).toEqual(['container:metrics:s64']);
  });

  it('a failed stream write for one server does not stop the others', async () => {
    const redis = makeRedis();
    const realXadd = redis.xadd;
    redis.xadd = async (...args: unknown[]) => {
      if (args[0] === 'container:metrics:s1') throw new Error('redis down');
      return realXadd(...args);
    };
    await collectContainerMetrics(batchBridge() as never, redis as never, ['s1', 's2'], log);
    expect(redis.calls.map((c) => c.stream)).toEqual(['container:metrics:s2']);
  });

  it('does not call the bridge for an empty server list', async () => {
    const bridge = batchBridge();
    await collectContainerMetrics(bridge as never, makeRedis() as never, [], log);
    expect(bridge.containerStatsBatch).not.toHaveBeenCalled();
  });

  it('writes correct MAXLEN to stream', async () => {
    const xaddArgs: unknown[][] = [];
    const redis = {
      xadd: async (...args: unknown[]) => {
        xaddArgs.push(args);
        return '0-0';
      },
      mget: async (...keys: string[]) => keys.map(() => null),
      expire: async () => 1,
    };
    await collectContainerMetrics(batchBridge() as never, redis as never, ['s1'], log);
    // args: [streamKey, 'MAXLEN', '~', '2880', '*', 'v', json]
    expect(xaddArgs[0]![1]).toBe('MAXLEN');
    expect(xaddArgs[0]![2]).toBe('~');
    expect(xaddArgs[0]![3]).toBe(String(CONTAINER_METRICS_MAXLEN));
  });

  it('reads all tickrates with one MGET and renews each stream TTL', async () => {
    const redis = makeRedis({
      'rcon:status:s1': JSON.stringify({ tickrate_rt: 40 }),
      'rcon:status:s2': 'null',
    });
    await collectContainerMetrics(batchBridge() as never, redis as never, ['s1', 's2'], log);
    expect(redis.mgetCalls).toEqual([['rcon:status:s1', 'rcon:status:s2']]);
    expect(redis.expireCalls).toEqual([
      ['container:metrics:s1', CONTAINER_METRICS_TTL_SECONDS],
      ['container:metrics:s2', CONTAINER_METRICS_TTL_SECONDS],
    ]);
    expect(writtenValue(redis.calls[0]).tickrate).toBe(40);
    expect(writtenValue(redis.calls[1]).tickrate).toBeUndefined();
  });

  it('includes tickrate when rcon:status contains tickrate_rt', async () => {
    const redis = makeRedis({
      'rcon:status:s1': JSON.stringify({ state: 'connected', tickrate_rt: 48.5 }),
    });
    await collectContainerMetrics(batchBridge() as never, redis as never, ['s1'], log);
    expect(redis.calls.length).toBe(1);
    expect(writtenValue(redis.calls[0]).tickrate).toBe(48.5);
  });

  it('tickrate is undefined when rcon:status has no tickrate_rt', async () => {
    const redis = makeRedis({
      'rcon:status:s1': JSON.stringify({ state: 'connected' }),
    });
    await collectContainerMetrics(batchBridge() as never, redis as never, ['s1'], log);
    expect(writtenValue(redis.calls[0]).tickrate).toBeUndefined();
  });

  it('tickrate is undefined when redis.get fails', async () => {
    const redis = makeRedis();
    redis.mget = async () => {
      throw new Error('redis down');
    };
    await collectContainerMetrics(batchBridge() as never, redis as never, ['s1'], log);
    expect(redis.calls.length).toBe(1);
    expect(writtenValue(redis.calls[0]).tickrate).toBeUndefined();
  });
});
