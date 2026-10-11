import { HOST_METRICS_STREAM, packHostMetrics } from '@squad/shared-config';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildIntegrationApp, type IntegrationHarness, loginAsOwner } from './harness.js';

const sample = {
  cpu_percent: 50,
  ram_used_bytes: 100,
  disk_used_bytes: 1,
  net_rx_bytes_per_sec: 0,
  net_tx_bytes_per_sec: 0,
  load_avg_1m: 0,
  load_avg_5m: 0,
  load_avg_15m: 0,
};

let h: IntegrationHarness;
let cookie: string;

beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: 76561198000000999n },
  });
  cookie = await loginAsOwner(h);
});

afterAll(async () => {
  await h.cleanup();
});

// Every case asserts on the exact contents of the one shared stream.
beforeEach(async () => {
  await h.redis.del(HOST_METRICS_STREAM);
});

describe('GET /api/v1/host/metrics/history', () => {
  it('returns paired ts/v arrays in chronological order', async () => {
    for (let i = 0; i < 5; i++) {
      const v = packHostMetrics({ ...sample, cpu_percent: i * 10 });
      await h.redis.xadd(HOST_METRICS_STREAM, '*', 'v', JSON.stringify(v));
    }
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/host/metrics/history?seconds=86400',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { ts: number[]; v: number[][] };
    expect(body.ts).toHaveLength(5);
    expect(body.v).toHaveLength(5);
    expect(body.v[0]?.[0]).toBe(0);
    expect(body.v[4]?.[0]).toBe(4 * 10 * 100);
    for (let i = 1; i < body.ts.length; i++) {
      expect(body.ts[i]).toBeGreaterThanOrEqual(body.ts[i - 1] ?? 0);
    }
  });

  it('respects the seconds window and excludes older samples', async () => {
    const old = packHostMetrics(sample);
    const oldId = `${Date.now() - 25 * 3600 * 1000}-0`;
    await h.redis.xadd(HOST_METRICS_STREAM, oldId, 'v', JSON.stringify(old));
    const recent = packHostMetrics({ ...sample, cpu_percent: 99 });
    await h.redis.xadd(HOST_METRICS_STREAM, '*', 'v', JSON.stringify(recent));
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/host/metrics/history?seconds=3600',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { ts: number[]; v: number[][] };
    expect(body.v).toHaveLength(1);
    expect(body.v[0]?.[0]).toBe(99 * 100);
  });

  it('returns empty arrays when stream is empty', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/host/metrics/history',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { ts: number[]; v: number[][] };
    expect(body.ts).toEqual([]);
    expect(body.v).toEqual([]);
  });

  it('skips samples whose v is valid JSON but not a number array', async () => {
    await h.redis.xadd(HOST_METRICS_STREAM, '*', 'v', JSON.stringify({ cpu: 1 }));
    await h.redis.xadd(HOST_METRICS_STREAM, '*', 'v', JSON.stringify(['a', 'b']));
    await h.redis.xadd(HOST_METRICS_STREAM, '*', 'v', 'not json');
    await h.redis.xadd(HOST_METRICS_STREAM, '*', 'v', JSON.stringify(packHostMetrics(sample)));
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/host/metrics/history',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { ts: number[]; v: number[][] };
    expect(body.v).toEqual([packHostMetrics(sample)]);
    expect(body.ts).toHaveLength(1);
  });

  it('defaults to a 24h window when seconds is omitted', async () => {
    const v = packHostMetrics(sample);
    await h.redis.xadd(HOST_METRICS_STREAM, '*', 'v', JSON.stringify(v));
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/host/metrics/history',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { ts: number[]; v: number[][] };
    expect(body.v).toHaveLength(1);
  });
});

describe('GET /api/v1/host/metrics/history cache', () => {
  const history = async (seconds: number) => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/host/metrics/history?seconds=${seconds}`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    return res.json() as { ts: number[]; v: number[][] };
  };
  const addSample = (cpu: number) =>
    h.redis.xadd(
      HOST_METRICS_STREAM,
      '*',
      'v',
      JSON.stringify(packHostMetrics({ ...sample, cpu_percent: cpu })),
    );

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('parses the stream once while no new sample has landed', async () => {
    await addSample(10);
    const xrange = vi.spyOn(h.redis, 'xrange');

    const first = await history(7_200);
    const second = await history(7_200);

    expect(second).toEqual(first);
    expect(first.v).toHaveLength(1);
    expect(xrange).toHaveBeenCalledTimes(1);
  });

  it('serves a new sample as soon as it lands', async () => {
    await addSample(10);
    await history(7_201);
    await addSample(20);

    expect((await history(7_201)).v).toHaveLength(2);
  });

  it('keeps one cached window per requested range', async () => {
    await addSample(10);
    const xrange = vi.spyOn(h.redis, 'xrange');

    await history(7_202);
    await history(7_203);
    await history(7_202);

    expect(xrange).toHaveBeenCalledTimes(2);
  });

  it('re-reads once the cached window is older than 15 s', async () => {
    await addSample(10);
    const xrange = vi.spyOn(h.redis, 'xrange');
    vi.useFakeTimers({ toFake: ['Date'] });

    await history(7_204);
    vi.setSystemTime(Date.now() + 16_000);
    await history(7_204);

    expect(xrange).toHaveBeenCalledTimes(2);
  });
});
