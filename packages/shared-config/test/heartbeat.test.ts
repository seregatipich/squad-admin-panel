import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  allProgressing,
  createProgressGate,
  DEFAULT_ITERATION_ALLOWANCE_MS,
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_PREFIX,
  HEARTBEAT_TTL_SECONDS,
  heartbeatKey,
  startHeartbeat,
  tickStaleAfterMs,
} from '../src/heartbeat.js';
import { defined } from './helpers/defined.js';

interface SetCall {
  key: string;
  value: string;
  ttl: number;
}

function fakeRedis(): { calls: SetCall[]; set: (...a: unknown[]) => Promise<'OK'> } {
  const calls: SetCall[] = [];
  return {
    calls,
    set: vi.fn(async (key: unknown, value: unknown, _mode: unknown, ttl: unknown) => {
      calls.push({ key: String(key), value: String(value), ttl: Number(ttl) });
      return 'OK' as const;
    }) as never,
  };
}

describe('heartbeat constants', () => {
  it('publishes every 5 seconds with a 30-second TTL', () => {
    expect(HEARTBEAT_INTERVAL_MS).toBe(5_000);
    expect(HEARTBEAT_TTL_SECONDS).toBe(30);
    expect(HEARTBEAT_PREFIX).toBe('worker:heartbeat:');
  });

  it('builds keys under the worker:heartbeat: namespace', () => {
    expect(heartbeatKey('rcon')).toBe('worker:heartbeat:rcon');
    expect(heartbeatKey('log-ingest')).toBe('worker:heartbeat:log-ingest');
  });
});

describe('startHeartbeat', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('publishes immediately on start before the first interval fires', async () => {
    const r = fakeRedis();
    const stop = startHeartbeat({ redis: r as never, name: 'rcon' });
    await vi.advanceTimersByTimeAsync(0);
    expect(r.calls.length).toBeGreaterThanOrEqual(1);
    const first = defined(r.calls[0]);
    expect(first.key).toBe('worker:heartbeat:rcon');
    expect(first.ttl).toBe(30);
    const payload = JSON.parse(first.value);
    expect(payload.name).toBe('rcon');
    expect(typeof payload.ts).toBe('string');
    expect(typeof payload.pid).toBe('number');
    expect(typeof payload.started_at).toBe('string');
    stop();
  });

  it('republishes on every interval until cancelled', async () => {
    const r = fakeRedis();
    const stop = startHeartbeat({ redis: r as never, name: 'log-ingest', intervalMs: 100 });
    await vi.advanceTimersByTimeAsync(0);
    const initial = r.calls.length;
    await vi.advanceTimersByTimeAsync(350);
    expect(r.calls.length).toBeGreaterThan(initial);
    const ticks = r.calls.length;
    stop();
    await vi.advanceTimersByTimeAsync(500);
    expect(r.calls.length).toBe(ticks);
  });

  it('publishes the statusFn text with the standard TTL', async () => {
    const r = fakeRedis();
    const stop = startHeartbeat({
      redis: r as never,
      name: 'metrics-sampler',
      intervalMs: 10,
      statusFn: () => 'sampling',
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(defined(r.calls[0]).ttl).toBe(HEARTBEAT_TTL_SECONDS);
    const payload = JSON.parse(defined(r.calls[0]).value);
    expect(payload.status).toBe('sampling');
    stop();
  });

  it('routes redis errors to onError without throwing', async () => {
    const onError = vi.fn();
    const stop = startHeartbeat({
      redis: {
        set: vi.fn(async () => {
          throw new Error('boom');
        }),
      } as never,
      name: 'discord',
      intervalMs: 50,
      onError,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(onError).toHaveBeenCalledOnce();
    expect((defined(onError.mock.calls[0])[0] as Error).message).toBe('boom');
    stop();
  });

  it('stops emitting after cancellation even if a tick is mid-flight', async () => {
    const r = fakeRedis();
    const stop = startHeartbeat({ redis: r as never, name: 'rcon', intervalMs: 25 });
    await vi.advanceTimersByTimeAsync(0);
    stop();
    const before = r.calls.length;
    await vi.advanceTimersByTimeAsync(200);
    expect(r.calls.length).toBe(before);
  });

  it('routes a throwing statusFn to onError instead of rejecting unhandled', async () => {
    const onError = vi.fn();
    const r = fakeRedis();
    const stop = startHeartbeat({
      redis: r as never,
      name: 'rcon',
      intervalMs: 50,
      onError,
      statusFn: () => {
        throw new Error('status boom');
      },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(onError).toHaveBeenCalledOnce();
    expect((defined(onError.mock.calls[0])[0] as Error).message).toBe('status boom');
    expect(r.calls).toHaveLength(0);
    stop();
  });

  it('omits status when statusFn returns undefined', async () => {
    const r = fakeRedis();
    const stop = startHeartbeat({
      redis: r as never,
      name: 'rcon',
      statusFn: () => undefined,
    });
    await vi.advanceTimersByTimeAsync(0);
    const payload = JSON.parse(defined(r.calls[0]).value);
    expect(payload.status).toBeUndefined();
    stop();
  });
});

describe('startHeartbeat shouldPublish', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('skips a beat while shouldPublish returns false and resumes when it returns true', async () => {
    const redis = fakeRedis();
    let healthy = true;
    const stop = startHeartbeat({
      redis: redis as never,
      name: 'gated',
      intervalMs: 1_000,
      shouldPublish: () => healthy,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(redis.calls).toHaveLength(1);

    healthy = false;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(redis.calls).toHaveLength(1);

    healthy = true;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(redis.calls).toHaveLength(2);
    stop();
  });

  it('reports a throwing gate through onError, skips that beat and keeps beating', async () => {
    const redis = fakeRedis();
    const errors: Error[] = [];
    let broken = true;
    const stop = startHeartbeat({
      redis: redis as never,
      name: 'throwing-gate',
      intervalMs: 1_000,
      shouldPublish: () => {
        if (broken) throw new Error('gate broke');
        return true;
      },
      onError: (err) => errors.push(err),
    });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(redis.calls).toHaveLength(0);
    expect(errors.map((e) => e.message)).toEqual(Array(3).fill('gate broke'));

    broken = false;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(redis.calls).toHaveLength(1);
    stop();
  });
});

describe('createProgressGate', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts fresh and goes stale after staleAfterMs without progress', () => {
    const gate = createProgressGate({ staleAfterMs: 500 });
    expect(gate.shouldPublish()).toBe(true);

    vi.setSystemTime(500);
    expect(gate.shouldPublish()).toBe(true);

    vi.setSystemTime(501);
    expect(gate.shouldPublish()).toBe(false);
  });

  it('markProgress makes a stale gate fresh again', () => {
    const gate = createProgressGate({ staleAfterMs: 100 });
    vi.setSystemTime(1_000);
    expect(gate.shouldPublish()).toBe(false);

    gate.markProgress();
    expect(gate.shouldPublish()).toBe(true);
  });

  it('lets the heartbeat age out while the work loop is wedged', async () => {
    vi.useFakeTimers();
    try {
      const redis = fakeRedis();
      const gate = createProgressGate({ staleAfterMs: 2_500 });
      const stop = startHeartbeat({
        redis: redis as never,
        name: 'wedged',
        intervalMs: 1_000,
        shouldPublish: gate.shouldPublish,
      });
      await vi.advanceTimersByTimeAsync(2_000);
      const beatsWhileHealthy = redis.calls.length;
      expect(beatsWhileHealthy).toBeGreaterThan(0);

      await vi.advanceTimersByTimeAsync(10_000);
      expect(redis.calls.length).toBeLessThanOrEqual(beatsWhileHealthy + 1);
      const beatsAfterWedge = redis.calls.length;

      gate.markProgress();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(redis.calls.length).toBeGreaterThan(beatsAfterWedge);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('tickStaleAfterMs', () => {
  it('is three intervals plus the iteration allowance', () => {
    expect(tickStaleAfterMs(30_000)).toBe(90_000 + DEFAULT_ITERATION_ALLOWANCE_MS);
    expect(tickStaleAfterMs(1_000, 2_000)).toBe(5_000);
  });
});

describe('allProgressing', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('publishes only while every gate is fresh', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const consumer = createProgressGate({ staleAfterMs: 100 });
    const reconcile = createProgressGate({ staleAfterMs: 100 });
    const shouldPublish = allProgressing([consumer, reconcile]);
    expect(shouldPublish()).toBe(true);

    vi.setSystemTime(90);
    consumer.markProgress();
    expect(shouldPublish()).toBe(true);

    vi.setSystemTime(150);
    expect(shouldPublish()).toBe(false);

    reconcile.markProgress();
    expect(shouldPublish()).toBe(true);
  });

  it('publishes when there are no gates', () => {
    expect(allProgressing([])()).toBe(true);
  });
});
