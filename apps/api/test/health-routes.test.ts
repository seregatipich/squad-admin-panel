import { readdirSync } from 'node:fs';
import { MONITORED_WORKERS } from '@squad/shared-config';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import healthPlugin, { UNMONITORED_WORKER_HEARTBEATS } from '../src/plugins/health.js';

function buildFakes() {
  const serverIds: string[] = [];
  return {
    serverIds,
    db: {
      execute: vi.fn().mockResolvedValue([{ '?column?': 1 }]),
      select: () => ({ from: () => ({ where: async () => serverIds.map((id) => ({ id })) }) }),
    },
    redis: {
      ping: vi.fn().mockResolvedValue('PONG'),
      scan: vi.fn().mockResolvedValue(['0', []]),
      get: vi.fn().mockResolvedValue(null),
      mget: vi.fn(async (keys: string[]) => keys.map((): string | null => null)),
    },
    bridge: {
      ping: vi.fn().mockResolvedValue({ pong: true, version: '1.0.0', hostname: 'test' }),
    },
    statusReconciler: {
      stats: vi.fn().mockResolvedValue({
        last_tick_at: new Date().toISOString(),
        last_tick_duration_ms: 50,
        last_tick_servers_inspected: 2,
        last_tick_budget_exceeded: false,
        consecutive_tick_errors: 0,
        servers_in_transient: 0,
        stuck_servers: [],
        stale_installs_failed: 0,
        bridge_failures_by_server: {},
      }),
    },
  };
}

let app: Awaited<ReturnType<typeof Fastify>>;
let fakes: ReturnType<typeof buildFakes>;

beforeEach(async () => {
  fakes = buildFakes();
  app = Fastify();
  app.decorate('db', fakes.db);
  app.decorate('redis', fakes.redis);
  app.decorate('bridge', fakes.bridge);
  app.decorate('statusReconciler', fakes.statusReconciler);
  await app.register(healthPlugin);
  await app.ready();
});

afterEach(async () => {
  await app.close();
});

describe('GET /health', () => {
  it('returns status ok with uptime and version', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe('ok');
    expect(typeof body.uptime_s).toBe('number');
    expect(body.version).toBeDefined();
  });
});

describe('GET /ready', () => {
  it('returns 200 when all subsystems healthy', async () => {
    const res = await app.inject({ method: 'GET', url: '/ready' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe('ok');
    expect(body.checks.postgres).toBe('ok');
    expect(body.checks.redis).toBe('ok');
    expect(body.checks.bridge).toBe('ok');
  });

  it('returns 503 when postgres fails', async () => {
    fakes.db.execute.mockRejectedValueOnce(new Error('connection refused'));
    const res = await app.inject({ method: 'GET', url: '/ready' });
    expect(res.statusCode).toBe(503);
    const body = res.json();
    expect(body.status).toBe('unavailable');
    expect(body.checks.postgres).toBe('fail');
    // #47: an anonymous probe never sees internal error text.
    expect(res.body).not.toContain('connection refused');
  });

  it('returns 503 when redis fails', async () => {
    fakes.redis.ping.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const res = await app.inject({ method: 'GET', url: '/ready' });
    expect(res.statusCode).toBe(503);
    const body = res.json();
    expect(body.status).toBe('unavailable');
    expect(body.checks.redis).toBe('fail');
    expect(res.body).not.toContain('ECONNREFUSED');
  });

  it('stays ready (200, degraded) when only the bridge fails: the panel works without it', async () => {
    fakes.bridge.ping.mockRejectedValueOnce(new Error('socket: ENOENT'));
    const res = await app.inject({ method: 'GET', url: '/ready' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe('degraded');
    expect(body.checks.bridge).toBe('fail');
    expect(res.body).not.toContain('ENOENT');
  });

  it('reports a bridge that answers pong:false as degraded, still 200', async () => {
    fakes.bridge.ping.mockResolvedValueOnce({ pong: false });
    const res = await app.inject({ method: 'GET', url: '/ready' });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('degraded');
    expect(res.json().checks.bridge).toBe('fail');
  });

  it('returns unavailable when redis ping is not PONG', async () => {
    fakes.redis.ping.mockResolvedValueOnce('LOADING');
    const res = await app.inject({ method: 'GET', url: '/ready' });
    expect(res.statusCode).toBe(503);
    expect(res.json().checks.redis).toBe('fail');
    expect(res.body).not.toContain('LOADING');
  });
});

describe('GET /ready for anonymous callers (#70)', () => {
  it('never discloses internal error text such as addresses or socket paths', async () => {
    fakes.db.execute.mockRejectedValueOnce(new Error('connect ECONNREFUSED 172.18.0.3:5432'));
    fakes.bridge.ping.mockRejectedValueOnce(
      new Error('connect ENOENT /run/panel-host-bridge/bridge.sock'),
    );
    const res = await app.inject({ method: 'GET', url: '/ready' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({
      status: 'unavailable',
      checks: { postgres: 'fail', redis: 'ok', bridge: 'fail' },
    });
    expect(res.body).not.toMatch(/172\.18|bridge\.sock|ECONNREFUSED|ENOENT/);
  });

  it('fails a check that does not answer within the probe timeout', async () => {
    const slowApp = Fastify();
    // Partial fakes: the plugin only calls the methods stubbed here.
    slowApp.decorate('db', fakes.db as never);
    slowApp.decorate('redis', fakes.redis as never);
    slowApp.decorate('bridge', { ping: () => new Promise(() => undefined) } as never);
    slowApp.decorate('statusReconciler', fakes.statusReconciler as never);
    await slowApp.register(healthPlugin, { readyCheckTimeoutMs: 50 });
    await slowApp.ready();
    try {
      const startedAt = Date.now();
      const res = await slowApp.inject({ method: 'GET', url: '/ready' });
      expect(Date.now() - startedAt).toBeLessThan(2_000);
      expect(res.statusCode).toBe(200);
      expect(res.json().checks.bridge).toBe('fail');
    } finally {
      await slowApp.close();
    }
  });

  it('gives up on a hung hard dependency after the default 1 s and answers 503', async () => {
    const hungApp = Fastify();
    hungApp.decorate('db', { execute: () => new Promise(() => undefined) } as never);
    hungApp.decorate('redis', fakes.redis as never);
    hungApp.decorate('bridge', fakes.bridge as never);
    hungApp.decorate('statusReconciler', fakes.statusReconciler as never);
    await hungApp.register(healthPlugin);
    await hungApp.ready();
    try {
      const startedAt = Date.now();
      const res = await hungApp.inject({ method: 'GET', url: '/ready' });
      expect(Date.now() - startedAt).toBeLessThan(2_000);
      expect(res.statusCode).toBe(503);
      expect(res.json().checks.postgres).toBe('fail');
    } finally {
      await hungApp.close();
    }
  });
});

describe('GET /ready caching', () => {
  it('probes each dependency once for requests inside the cache window', async () => {
    await Promise.all([
      app.inject({ method: 'GET', url: '/ready' }),
      app.inject({ method: 'GET', url: '/ready' }),
    ]);
    await app.inject({ method: 'GET', url: '/ready' });
    await app.inject({ method: 'GET', url: '/api/v1/health/dependencies' });
    expect(fakes.db.execute).toHaveBeenCalledTimes(1);
    expect(fakes.redis.ping).toHaveBeenCalledTimes(1);
    expect(fakes.bridge.ping).toHaveBeenCalledTimes(1);
  });

  it('probes again once the cache window has passed, so recovery is noticed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      fakes.db.execute.mockRejectedValueOnce(new Error('down'));
      expect((await app.inject({ method: 'GET', url: '/ready' })).statusCode).toBe(503);
      expect((await app.inject({ method: 'GET', url: '/ready' })).statusCode).toBe(503);
      vi.setSystemTime(Date.now() + 2_500);
      expect((await app.inject({ method: 'GET', url: '/ready' })).statusCode).toBe(200);
      expect(fakes.db.execute).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('GET /api/v1/health/dependencies', () => {
  it('reports ok/fail per check with 200 and hides error text', async () => {
    fakes.redis.ping.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const res = await app.inject({ method: 'GET', url: '/api/v1/health/dependencies' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe('unavailable');
    expect(body.checks).toEqual({ postgres: 'ok', redis: 'fail', bridge: 'ok' });
    expect(res.body).not.toContain('ECONNREFUSED');
  });
});

describe('GET /api/v1/health/workers', () => {
  const keyOf = (name: string) => `worker:heartbeat:${name}`;
  /** Answers MGET with the given payloads by key, `null` for every other key. */
  function heartbeats(byName: Record<string, string>) {
    fakes.redis.mget.mockImplementationOnce(async (keys: string[]) =>
      keys.map((key) => byName[key.slice('worker:heartbeat:'.length)] ?? null),
    );
  }

  it('returns empty items when no heartbeat keys exist', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/health/workers' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.items).toEqual([]);
    expect(body.total).toBe(0);
  });

  it('reads every known heartbeat with one MGET instead of scanning the keyspace', async () => {
    fakes.serverIds.push('srv-1', 'srv-2');

    await app.inject({ method: 'GET', url: '/api/v1/health/workers' });

    expect(fakes.redis.scan).not.toHaveBeenCalled();
    expect(fakes.redis.get).not.toHaveBeenCalled();
    expect(fakes.redis.mget).toHaveBeenCalledTimes(1);
    expect(fakes.redis.mget.mock.calls[0]?.[0]).toEqual([
      ...MONITORED_WORKERS.map(keyOf),
      ...UNMONITORED_WORKER_HEARTBEATS.map(keyOf),
      keyOf('rnsquadjs:srv-1'),
      keyOf('rnsquadjs:srv-2'),
    ]);
  });

  it('returns parsed heartbeat payloads sorted by name', async () => {
    const now = Date.now();
    fakes.serverIds.push('srv-1');
    heartbeats({
      rcon: JSON.stringify({ name: 'rcon', ts: new Date(now - 1000).toISOString(), status: 'ok' }),
      'log-ingest': JSON.stringify({
        name: 'log-ingest',
        ts: new Date(now - 500).toISOString(),
        status: 'ok',
      }),
      'rnsquadjs:srv-1': JSON.stringify({
        name: 'rnsquadjs:srv-1',
        ts: new Date(now).toISOString(),
        status: 'ok',
      }),
    });

    const res = await app.inject({ method: 'GET', url: '/api/v1/health/workers' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBe(3);
    expect(body.items.map((item: { name: string }) => item.name)).toEqual([
      'log-ingest',
      'rcon',
      'rnsquadjs:srv-1',
    ]);
    expect(typeof body.items[0].age_ms).toBe('number');
    expect(body.items[1]).toMatchObject({ name: 'rcon', status: 'ok' });
  });

  it('filters out malformed JSON payloads', async () => {
    heartbeats({ rcon: 'not-json' });
    const res = await app.inject({ method: 'GET', url: '/api/v1/health/workers' });
    expect(res.json().total).toBe(0);
  });

  it('knows the heartbeat name of every worker package', () => {
    const workersDir = new URL('../../workers/', import.meta.url);
    const workerNames = readdirSync(workersDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_'))
      .map((entry) => entry.name);
    const known = new Set<string>([...MONITORED_WORKERS, ...UNMONITORED_WORKER_HEARTBEATS]);
    expect(workerNames.filter((name) => !known.has(name))).toEqual([]);
  });
});

describe('GET /api/v1/health/reconciler', () => {
  it('returns stats with healthy=true when reconciler is alive', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/health/reconciler' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.healthy).toBe(true);
    expect(body.last_tick_at).toBeDefined();
  });

  it('returns healthy=false when last_tick_at is null', async () => {
    fakes.statusReconciler.stats.mockResolvedValueOnce({
      last_tick_at: null,
      last_tick_duration_ms: null,
      last_tick_servers_inspected: 0,
      last_tick_budget_exceeded: false,
      consecutive_tick_errors: 0,
      servers_in_transient: 0,
      stuck_servers: [],
      stale_installs_failed: 0,
      bridge_failures_by_server: {},
    });
    const res = await app.inject({ method: 'GET', url: '/api/v1/health/reconciler' });
    expect(res.json().healthy).toBe(false);
  });

  it('returns healthy=false when consecutive_tick_errors > 0', async () => {
    fakes.statusReconciler.stats.mockResolvedValueOnce({
      last_tick_at: new Date().toISOString(),
      last_tick_duration_ms: 10,
      last_tick_servers_inspected: 1,
      last_tick_budget_exceeded: false,
      consecutive_tick_errors: 3,
      servers_in_transient: 0,
      stuck_servers: [],
      stale_installs_failed: 0,
      bridge_failures_by_server: {},
    });
    const res = await app.inject({ method: 'GET', url: '/api/v1/health/reconciler' });
    expect(res.json().healthy).toBe(false);
  });

  it('returns healthy=false when stuck_servers exist', async () => {
    fakes.statusReconciler.stats.mockResolvedValueOnce({
      last_tick_at: new Date().toISOString(),
      last_tick_duration_ms: 10,
      last_tick_servers_inspected: 1,
      last_tick_budget_exceeded: false,
      consecutive_tick_errors: 0,
      servers_in_transient: 1,
      stuck_servers: [
        { id: 'abc', status: 'starting', updated_at: new Date().toISOString(), age_ms: 60000 },
      ],
      stale_installs_failed: 0,
      bridge_failures_by_server: {},
    });
    const res = await app.inject({ method: 'GET', url: '/api/v1/health/reconciler' });
    expect(res.json().healthy).toBe(false);
  });

  it('returns healthy=false when last tick is stale (>12s ago)', async () => {
    fakes.statusReconciler.stats.mockResolvedValueOnce({
      last_tick_at: new Date(Date.now() - 15_000).toISOString(),
      last_tick_duration_ms: 10,
      last_tick_servers_inspected: 1,
      last_tick_budget_exceeded: false,
      consecutive_tick_errors: 0,
      servers_in_transient: 0,
      stuck_servers: [],
      stale_installs_failed: 0,
      bridge_failures_by_server: {},
    });
    const res = await app.inject({ method: 'GET', url: '/api/v1/health/reconciler' });
    expect(res.json().healthy).toBe(false);
  });
});
