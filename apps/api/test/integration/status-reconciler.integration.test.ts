import { randomUUID } from 'node:crypto';
import { BridgeError } from '@squad/bridge-client';
import { servers } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  CRASH_LOOP_THRESHOLD,
  INSPECT_CONCURRENCY,
  SETTLED_POLL_INTERVAL_MS,
  TICK_BUDGET_MS,
} from '../../src/plugins/status-reconciler.js';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from './harness.js';

const OWNER_STEAM_ID = 76561198000000777n;

const createBody = {
  display_name: 'Reconciler Server',
  slug: 'reconciler-server',
  description: 'reconciler integration fixture',
  game_port: 7787,
  query_port: 27165,
  beacon_port: 15000,
  rcon_port: 21114,
  max_players: 80,
  tickrate: 50,
  multihome: '0.0.0.0',
  extra_args: '',
};

let h: IntegrationHarness;
let stockContainerInspect: IntegrationHarness['bridge']['containerInspect'];
let stockContainerInspectBatch: IntegrationHarness['bridge']['containerInspectBatch'];

beforeAll(async () => {
  // The plugin's 4 s background loop would otherwise tick in the middle of a
  // case on this long-lived harness, consuming the case's scripted inspects or
  // turning its tickNow() into a no-op while the loop's tick is in flight.
  // Only the interval is faked: every case drives ticks through tickNow().
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  h = await buildIntegrationApp({
    seedOwner: { steamId64: OWNER_STEAM_ID },
    bridge: makeFakeBridge(),
    withStatusReconciler: true,
  });
  stockContainerInspect = h.bridge.containerInspect;
  stockContainerInspectBatch = h.bridge.containerInspectBatch;
});

afterAll(async () => {
  await h.cleanup();
  vi.useRealTimers();
});

// Every case creates the same slug and ports, and a tick inspects every
// transient server, so each case starts with no servers and the stock bridge.
afterEach(async () => {
  vi.restoreAllMocks();
  h.bridge.containerInspect = stockContainerInspect;
  h.bridge.containerInspectBatch = stockContainerInspectBatch;
  await h.db.delete(servers);
});

async function createServer(): Promise<string> {
  const cookie = await loginAsOwner(h);
  const r = await h.app.inject({
    method: 'POST',
    url: '/api/v1/servers',
    headers: { cookie },
    payload: createBody,
  });
  return r.json<{ id: string }>().id;
}

describe('status-reconciler tick', () => {
  it("flips status='stopping' to 'stopped' once docker reports exited", async () => {
    const id = await createServer();
    await h.db
      .update(servers)
      .set({ status: 'stopping', updatedAt: new Date(), containerId: 'docker-container-def' })
      .where(eq(servers.id, id));
    h.bridge.containerInspect = async ({ name }) => ({
      name,
      state: 'exited',
      running: false,
      pid: 0,
      started_at: '2026-04-26T00:00:00Z',
      finished_at: '2026-04-26T00:01:00Z',
      exit_code: 0,
      image: 'squad-server:latest',
      restart_count: 0,
      labels: {},
    });

    await h.app.statusReconciler.tickNow();

    const [row] = await h.db.select().from(servers).where(eq(servers.id, id));
    expect(row?.status).toBe('stopped');
    expect(row?.containerId).toBe('docker-container-def');
  });

  it("flips status='starting' to 'running' once docker reports running", async () => {
    const id = await createServer();
    await h.db
      .update(servers)
      .set({ status: 'starting', updatedAt: new Date(), containerId: 'docker-container-abc' })
      .where(eq(servers.id, id));
    h.bridge.containerInspect = async ({ name }) => ({
      name,
      state: 'running',
      running: true,
      pid: 12345,
      started_at: '2026-04-26T00:00:00Z',
      finished_at: '',
      exit_code: 0,
      image: 'squad-server:latest',
      restart_count: 0,
      labels: {},
    });

    await h.app.statusReconciler.tickNow();

    const [row] = await h.db.select().from(servers).where(eq(servers.id, id));
    expect(row?.status).toBe('running');
    // #78: the reconciler must not replace the Docker container id with a PID.
    expect(row?.containerId).toBe('docker-container-abc');
  });

  it('treats not_found as stopped — never leaves a row stuck on a missing container', async () => {
    const id = await createServer();
    await h.db
      .update(servers)
      .set({ status: 'stopping', updatedAt: new Date() })
      .where(eq(servers.id, id));
    h.bridge.containerInspect = async ({ name }) => ({
      name,
      state: 'not_found',
      running: false,
      pid: 0,
      started_at: '',
      finished_at: '',
      exit_code: 0,
      image: '',
      restart_count: 0,
      labels: {},
    });

    await h.app.statusReconciler.tickNow();

    const [row] = await h.db.select().from(servers).where(eq(servers.id, id));
    expect(row?.status).toBe('stopped');
  });

  it('keeps DB status untouched when docker returns an unknown state and surfaces a stuck server', async () => {
    const id = await createServer();
    const stuckSince = new Date(Date.now() - 10 * 60_000);
    await h.db
      .update(servers)
      .set({ status: 'stopping', updatedAt: stuckSince })
      .where(eq(servers.id, id));
    h.bridge.containerInspect = async ({ name }) => ({
      name,
      state: 'mystery-state',
      running: false,
      pid: 0,
      started_at: '',
      finished_at: '',
      exit_code: 0,
      image: '',
      restart_count: 0,
      labels: {},
    });

    await h.app.statusReconciler.tickNow();

    const [row] = await h.db.select().from(servers).where(eq(servers.id, id));
    expect(row?.status).toBe('stopping');
    const stats = await h.app.statusReconciler.stats();
    expect(stats.stuck_servers.find((s) => s.id === id)).toBeDefined();
  });

  it('counts consecutive bridge failures without crashing the loop', async () => {
    const id = await createServer();
    await h.db
      .update(servers)
      .set({ status: 'stopping', updatedAt: new Date() })
      .where(eq(servers.id, id));
    let failCount = 0;
    h.bridge.containerInspect = async () => {
      failCount++;
      throw new Error('bridge unavailable');
    };

    await h.app.statusReconciler.tickNow();
    await h.app.statusReconciler.tickNow();
    await h.app.statusReconciler.tickNow();

    expect(failCount).toBe(3);
    const stats = await h.app.statusReconciler.stats();
    expect(stats.bridge_failures_by_server[id]).toBe(3);
  });

  it('clears the bridge-failure counter when the next inspect succeeds', async () => {
    const id = await createServer();
    await h.db
      .update(servers)
      .set({ status: 'stopping', updatedAt: new Date() })
      .where(eq(servers.id, id));
    let calls = 0;
    h.bridge.containerInspect = async ({ name }) => {
      calls++;
      if (calls === 1) throw new Error('bridge briefly unreachable');
      return {
        name,
        state: 'exited',
        running: false,
        pid: 0,
        started_at: '',
        finished_at: '',
        exit_code: 0,
        image: '',
        restart_count: 0,
        labels: {},
      };
    };

    await h.app.statusReconciler.tickNow();
    await h.app.statusReconciler.tickNow();

    const [row] = await h.db.select().from(servers).where(eq(servers.id, id));
    expect(row?.status).toBe('stopped');
    const stats = await h.app.statusReconciler.stats();
    expect(stats.bridge_failures_by_server[id]).toBeUndefined();
  });
});

describe('reconciler — crash detection while the status stays running (#37)', () => {
  function runningInspect(restartCount: number): IntegrationHarness['bridge']['containerInspect'] {
    return async ({ name }) => ({
      name,
      state: 'running',
      running: true,
      pid: 4242,
      started_at: '2026-04-26T00:00:00Z',
      finished_at: '2026-04-26T00:00:00Z',
      exit_code: 137,
      oom_killed: false,
      image: 'squad-server:latest',
      restart_count: restartCount,
      labels: {},
    });
  }

  it('records a crash when Docker restarted the container between ticks, and fails a crash loop', async () => {
    const id = await createServer();
    await h.db
      .update(servers)
      .set({ status: 'running', updatedAt: new Date() })
      .where(eq(servers.id, id));
    const statusFrames: Array<{ status: string; source: string }> = [];
    const unsubscribe = h.app.liveBus.subscribe((event) => {
      if (event.type === 'server.status' && event.data.server_id === id) {
        statusFrames.push({ status: event.data.status, source: event.data.source });
      }
    });
    try {
      // First observation only sets the restart-count baseline.
      h.bridge.containerInspect = runningInspect(0);
      await h.app.statusReconciler.tickNow();
      expect(await h.redis.zcard(`crashes:${id}`)).toBe(0);

      // Docker's restart policy brought the crashed container back before the
      // next tick: running → running, restart_count 0 → 1.
      h.bridge.containerInspect = runningInspect(1);
      await h.app.statusReconciler.tickNow();
      expect(await h.redis.zcard(`crashes:${id}`)).toBe(1);
      expect(statusFrames).toContainEqual({ status: 'running', source: 'crash_detected' });

      h.bridge.containerInspect = runningInspect(2);
      await h.app.statusReconciler.tickNow();
      h.bridge.containerInspect = runningInspect(3);
      await h.app.statusReconciler.tickNow();

      const [row] = await h.db.select().from(servers).where(eq(servers.id, id));
      expect(row?.status).toBe('failed');
      expect(statusFrames).toContainEqual({ status: 'failed', source: 'crash_loop' });
    } finally {
      unsubscribe();
      await h.redis.del(`crashes:${id}`);
    }
  });
});

describe('POST /api/v1/servers/:id/reconcile', () => {
  it('forces an immediate reconcile and returns the resulting state', async () => {
    const cookie = await loginAsOwner(h);
    const id = await createServer();
    await h.db
      .update(servers)
      .set({ status: 'stopping', updatedAt: new Date(), containerId: 'docker-container-ghi' })
      .where(eq(servers.id, id));
    h.bridge.containerInspect = async ({ name }) => ({
      name,
      state: 'exited',
      running: false,
      pid: 0,
      started_at: '',
      finished_at: '',
      exit_code: 0,
      image: '',
      restart_count: 0,
      labels: {},
    });

    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${id}/reconcile`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    const body = resp.json<{
      previous_status: string;
      new_status: string;
      changed: boolean;
      inspected_state: string;
    }>();
    expect(body.previous_status).toBe('stopping');
    expect(body.new_status).toBe('stopped');
    expect(body.changed).toBe(true);

    const [row] = await h.db.select().from(servers).where(eq(servers.id, id));
    expect(row?.status).toBe('stopped');
    expect(row?.containerId).toBe('docker-container-ghi');
  });

  it('returns 502 when the bridge throws — but the next reconcile can still recover', async () => {
    const cookie = await loginAsOwner(h);
    const id = await createServer();
    await h.db
      .update(servers)
      .set({ status: 'stopping', updatedAt: new Date() })
      .where(eq(servers.id, id));
    let calls = 0;
    h.bridge.containerInspect = async ({ name }) => {
      calls++;
      if (calls === 1) throw new Error('bridge unavailable');
      return {
        name,
        state: 'exited',
        running: false,
        pid: 0,
        started_at: '',
        finished_at: '',
        exit_code: 0,
        image: '',
        restart_count: 0,
        labels: {},
      };
    };

    const fail = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${id}/reconcile`,
      headers: { cookie },
    });
    expect(fail.statusCode).toBe(502);

    const ok = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${id}/reconcile`,
      headers: { cookie },
    });
    expect(ok.statusCode).toBe(200);
    const [row] = await h.db.select().from(servers).where(eq(servers.id, id));
    expect(row?.status).toBe('stopped');
  });

  it('returns 404 for a deleted or unknown server', async () => {
    const cookie = await loginAsOwner(h);
    const resp = await h.app.inject({
      method: 'POST',
      url: '/api/v1/servers/019e0000-0000-7000-8000-000000000000/reconcile',
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(404);
  });
});

describe('reconciler — fail-safe behavior', () => {
  it("does NOT touch 'installing' rows even when docker reports not_found", async () => {
    const id = await createServer();
    const installingSince = new Date(Date.now() - 60_000);
    await h.db
      .update(servers)
      .set({ status: 'installing', updatedAt: installingSince })
      .where(eq(servers.id, id));
    h.bridge.containerInspect = async ({ name }) => ({
      name,
      state: 'not_found',
      running: false,
      pid: 0,
      started_at: '',
      finished_at: '',
      exit_code: 0,
      image: '',
      restart_count: 0,
      labels: {},
    });

    await h.app.statusReconciler.tickNow();

    const [row] = await h.db.select().from(servers).where(eq(servers.id, id));
    expect(row?.status).toBe('installing');
  });

  it("flips an 'installing' row older than STALE_INSTALL_AFTER_MS to 'failed'", async () => {
    const id = await createServer();
    const ancient = new Date(Date.now() - 31 * 60_000);
    await h.db
      .update(servers)
      .set({ status: 'installing', updatedAt: ancient })
      .where(eq(servers.id, id));

    await h.app.statusReconciler.tickNow();

    const [row] = await h.db.select().from(servers).where(eq(servers.id, id));
    expect(row?.status).toBe('failed');
  });

  it('runs per-server inspects in parallel — slow servers do not delay fast ones', async () => {
    const fastId = await createServer();
    const slowCookie = await loginAsOwner(h);
    const slowResp = await h.app.inject({
      method: 'POST',
      url: '/api/v1/servers',
      headers: { cookie: slowCookie },
      payload: {
        ...createBody,
        slug: 'reconciler-slow',
        display_name: 'Slow',
        game_port: 7788,
        query_port: 27166,
        beacon_port: 15001,
        rcon_port: 21115,
      },
    });
    const slowId = slowResp.json<{ id: string }>().id;

    await h.db
      .update(servers)
      .set({ status: 'starting', updatedAt: new Date() })
      .where(eq(servers.id, fastId));
    await h.db
      .update(servers)
      .set({ status: 'starting', updatedAt: new Date() })
      .where(eq(servers.id, slowId));

    // Deterministic stand-in for a slow bridge call: the slow server's inspect
    // only returns after the fast server's inspect has completed, and the fast
    // one only completes once the slow one is in flight. A tick that inspected
    // servers one at a time, in either order, would leave its first call
    // waiting on one that never starts; the bounded waits turn that into a
    // failed assertion instead of a hang, and a parallel tick never waits on
    // the timer at all.
    let markSlowInFlight = (): void => undefined;
    const slowInFlight = new Promise<void>((resolve) => {
      markSlowInFlight = resolve;
    });
    let markFastDone = (): void => undefined;
    const fastDone = new Promise<void>((resolve) => {
      markFastDone = resolve;
    });
    const settlesWithin = async (event: Promise<void>, ms: number): Promise<boolean> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const settled = await Promise.race([
        event.then(() => true),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), ms);
        }),
      ]);
      clearTimeout(timer);
      return settled;
    };
    const overlap = { fastSawSlowInFlight: false, slowOutlivedFast: false };
    h.bridge.containerInspect = async ({ name }) => {
      if (name.endsWith(slowId)) {
        markSlowInFlight();
        overlap.slowOutlivedFast = await settlesWithin(fastDone, 5_000);
      } else {
        overlap.fastSawSlowInFlight = await settlesWithin(slowInFlight, 5_000);
        markFastDone();
      }
      return {
        name,
        state: 'running',
        running: true,
        pid: 1,
        started_at: '',
        finished_at: '',
        exit_code: 0,
        image: 'squad-server:latest',
        restart_count: 0,
        labels: {},
      };
    };

    await h.app.statusReconciler.tickNow();

    expect(overlap).toEqual({ fastSawSlowInFlight: true, slowOutlivedFast: true });
    const [fast] = await h.db.select().from(servers).where(eq(servers.id, fastId));
    const [slow] = await h.db.select().from(servers).where(eq(servers.id, slowId));
    expect(fast?.status).toBe('running');
    expect(slow?.status).toBe('running');
  });

  it('runs an immediate recovery tick on plugin ready (api-restart scenario)', async () => {
    // The harness already registered the plugin with onReady-fired tick before
    // this test runs. Re-create the same scenario by inserting a stuck row,
    // then re-running the recovery via the public tickNow handle — this is
    // the exact code path onReady invokes on a fresh process.
    const id = await createServer();
    await h.db
      .update(servers)
      .set({ status: 'stopping', updatedAt: new Date() })
      .where(eq(servers.id, id));
    h.bridge.containerInspect = async ({ name }) => ({
      name,
      state: 'exited',
      running: false,
      pid: 0,
      started_at: '',
      finished_at: '',
      exit_code: 0,
      image: '',
      restart_count: 0,
      labels: {},
    });
    await h.app.statusReconciler.tickNow();
    const [row] = await h.db.select().from(servers).where(eq(servers.id, id));
    expect(row?.status).toBe('stopped');
  });
});

describe('GET /api/v1/health/reconciler', () => {
  it('returns stats including stuck servers and a healthy flag', async () => {
    // #246: this route now requires host:view (previously unguarded under the
    // fail-open default), so requests need the owner cookie.
    const cookie = await loginAsOwner(h);
    const id = await createServer();
    const oldUpdate = new Date(Date.now() - 5 * 60_000);
    await h.db
      .update(servers)
      .set({ status: 'stopping', updatedAt: oldUpdate })
      .where(eq(servers.id, id));

    await h.app.statusReconciler.tickNow();

    const resp = await h.app.inject({
      method: 'GET',
      url: '/api/v1/health/reconciler',
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    const body = resp.json<{
      last_tick_at: string | null;
      stuck_servers: Array<{ id: string }>;
      healthy: boolean;
    }>();
    expect(body.last_tick_at).not.toBeNull();
    // After a successful tick the row was flipped to 'running' (default
    // FakeBridge inspect returns running=true), so it's no longer stuck.
    // Re-stick it and inspect again to verify the stuck path is observable.
    await h.db
      .update(servers)
      .set({ status: 'stopping', updatedAt: oldUpdate })
      .where(eq(servers.id, id));
    h.bridge.containerInspect = async ({ name }) => ({
      name,
      state: 'mystery',
      running: false,
      pid: 0,
      started_at: '',
      finished_at: '',
      exit_code: 0,
      image: '',
      restart_count: 0,
      labels: {},
    });
    await h.app.statusReconciler.tickNow();
    const stuckResp = await h.app.inject({
      method: 'GET',
      url: '/api/v1/health/reconciler',
      headers: { cookie },
    });
    const stuckBody = stuckResp.json<{
      stuck_servers: Array<{ id: string; status: string; age_ms: number }>;
      healthy: boolean;
    }>();
    expect(stuckBody.stuck_servers.find((s) => s.id === id)).toBeDefined();
    expect(stuckBody.healthy).toBe(false);
  });
});

describe('crash-loop detection on the live tick path (#1345)', () => {
  it("flips a server to 'failed' after CRASH_LOOP_THRESHOLD unrequested restarts", async () => {
    const id = await createServer();
    await h.redis.del(`crashes:${id}`, `stop:requested:${id}`);
    await h.db
      .update(servers)
      .set({ status: 'running', updatedAt: new Date() })
      .where(eq(servers.id, id));
    // Docker keeps restarting the container: every observed state change comes
    // with a higher restart_count. The first observation only sets a baseline.
    const observations = [
      { state: 'restarting', running: false },
      { state: 'running', running: true },
      { state: 'restarting', running: false },
      { state: 'running', running: true },
    ];
    let restartCount = 0;
    let current = observations[0];
    h.bridge.containerInspect = async ({ name }) => ({
      name,
      state: current?.state ?? 'running',
      running: current?.running ?? true,
      pid: 1,
      started_at: '',
      finished_at: '',
      exit_code: 137,
      image: 'squad-server:latest',
      restart_count: restartCount,
      labels: {},
    });

    const statuses: string[] = [];
    for (const observation of observations) {
      restartCount++;
      current = observation;
      await h.app.statusReconciler.tickNow();
      const [row] = await h.db.select().from(servers).where(eq(servers.id, id));
      statuses.push(row?.status ?? '');
    }

    expect(await h.redis.zcard(`crashes:${id}`)).toBe(CRASH_LOOP_THRESHOLD);
    expect(statuses.at(-1)).toBe('failed');
    expect(statuses.slice(0, -1)).not.toContain('failed');
  });
});

describe('reconciler stats (#86)', () => {
  it('counts only starting/stopping rows as transient and ignores external servers', async () => {
    const containerId = await createServer();
    await h.db
      .update(servers)
      .set({ status: 'running', updatedAt: new Date() })
      .where(eq(servers.id, containerId));
    const externalId = randomUUID();
    await h.db.insert(servers).values({
      id: externalId,
      displayName: 'External stuck',
      slug: `external-stuck-${externalId.slice(0, 8)}`,
      status: 'starting',
      runtime: 'external',
      updatedAt: new Date(Date.now() - 10 * 60_000),
    });

    await h.app.statusReconciler.tickNow();
    const stats = await h.app.statusReconciler.stats();

    expect(stats.last_tick_servers_inspected).toBe(1);
    expect(stats.servers_in_transient).toBe(0);
    expect(stats.stuck_servers.map((s) => s.id)).not.toContain(externalId);
  });

  it('reports rows still converging as servers_in_transient', async () => {
    const id = await createServer();
    await h.db
      .update(servers)
      .set({ status: 'stopping', updatedAt: new Date() })
      .where(eq(servers.id, id));
    h.bridge.containerInspect = async ({ name }) => ({
      name,
      state: 'removing',
      running: false,
      pid: 0,
      started_at: '',
      finished_at: '',
      exit_code: 0,
      image: '',
      restart_count: 0,
      labels: {},
    });

    await h.app.statusReconciler.tickNow();
    const stats = await h.app.statusReconciler.stats();

    expect(stats.last_tick_servers_inspected).toBe(1);
    expect(stats.servers_in_transient).toBe(1);
  });
});

describe('reconciler bridge cost', () => {
  const runningInspect = (name: string) => ({
    name,
    state: 'running',
    running: true,
    pid: 1,
    started_at: '',
    finished_at: '',
    exit_code: 0,
    image: 'squad-server:latest',
    restart_count: 0,
    labels: {},
  });

  async function seedServers(count: number, status: string): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const id = randomUUID();
      await h.db.insert(servers).values({
        id,
        displayName: `Cost ${status} ${i}`,
        slug: `cost-${status}-${i}-${id.slice(0, 8)}`,
        status,
      });
      ids.push(id);
    }
    return ids;
  }

  it('inspects every due server with ONE batched bridge call and no per-server forks', async () => {
    const ids = await seedServers(5, 'running');
    const batches: string[][] = [];
    const single = vi.fn(stockContainerInspect);
    h.bridge.containerInspect = single;
    h.bridge.containerInspectBatch = async ({ names }) => {
      batches.push(names);
      return { containers: names.map(runningInspect) };
    };

    await h.app.statusReconciler.tickNow();

    expect(batches).toHaveLength(1);
    expect([...(batches[0] ?? [])].sort()).toEqual(ids.map((id) => `squad-${id}`).sort());
    expect(single).not.toHaveBeenCalled();
  });

  it('applies the batched results to the right rows', async () => {
    const [startingId, stoppingId] = [
      ...(await seedServers(1, 'starting')),
      ...(await seedServers(1, 'stopping')),
    ] as [string, string];
    h.bridge.containerInspectBatch = async ({ names }) => ({
      containers: names.map((name) =>
        name.endsWith(startingId)
          ? runningInspect(name)
          : { ...runningInspect(name), state: 'exited', running: false },
      ),
    });

    await h.app.statusReconciler.tickNow();

    const [starting] = await h.db.select().from(servers).where(eq(servers.id, startingId));
    const [stopping] = await h.db.select().from(servers).where(eq(servers.id, stoppingId));
    expect(starting?.status).toBe('running');
    expect(stopping?.status).toBe('stopped');
  });

  it('counts a failed batch against every server it covered and recovers on the next tick', async () => {
    const ids = await seedServers(2, 'running');
    h.bridge.containerInspectBatch = async () => {
      throw new BridgeError('runtime_error', 'docker daemon unreachable');
    };
    await h.app.statusReconciler.tickNow();
    let stats = await h.app.statusReconciler.stats();
    // Counters of servers deleted by earlier cases may linger until the next full tick.
    expect(stats.bridge_failures_by_server).toMatchObject(
      Object.fromEntries(ids.map((id) => [id, 1])),
    );

    h.bridge.containerInspectBatch = stockContainerInspectBatch;
    await h.app.statusReconciler.tickNow();
    stats = await h.app.statusReconciler.stats();
    for (const id of ids) expect(stats.bridge_failures_by_server).not.toHaveProperty(id);
  });

  it('polls settled (stopped/ready) servers every SETTLED_POLL_INTERVAL_MS, the others every tick', async () => {
    const [runningId] = (await seedServers(1, 'running')) as [string];
    const [stoppedId] = (await seedServers(1, 'stopped')) as [string];
    const [readyId] = (await seedServers(1, 'ready')) as [string];
    const batches: string[][] = [];
    h.bridge.containerInspectBatch = async ({ names }) => {
      batches.push([...names].sort());
      return {
        containers: names.map((name) =>
          name.endsWith(runningId)
            ? runningInspect(name)
            : { ...runningInspect(name), state: 'exited', running: false },
        ),
      };
    };
    const start = Date.now() + 10 * 60_000;
    const now = vi.spyOn(Date, 'now');
    const tickAt = async (offsetMs: number) => {
      now.mockReturnValue(start + offsetMs);
      await h.app.statusReconciler.tickNow();
    };
    const all = [runningId, stoppedId, readyId].map((id) => `squad-${id}`).sort();

    await tickAt(0);
    await tickAt(4_000);
    await tickAt(8_000);
    await tickAt(SETTLED_POLL_INTERVAL_MS + 1_000);
    await tickAt(SETTLED_POLL_INTERVAL_MS + 5_000);

    expect(batches).toEqual([
      all,
      [`squad-${runningId}`],
      [`squad-${runningId}`],
      all,
      [`squad-${runningId}`],
    ]);
  });

  it('does not lose crash-detection state of settled servers on ticks that skip them', async () => {
    const [stoppedId] = (await seedServers(1, 'stopped')) as [string];
    h.bridge.containerInspect = async ({ name }) => ({
      ...runningInspect(name),
      state: 'exited',
      running: false,
      restart_count: 4,
    });
    const start = Date.now() + 20 * 60_000;
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(start);
    await h.app.statusReconciler.tickNow();
    now.mockReturnValue(start + 4_000);
    await h.app.statusReconciler.tickNow();
    now.mockReturnValue(start + SETTLED_POLL_INTERVAL_MS + 1_000);
    h.bridge.containerInspect = async ({ name }) => ({
      ...runningInspect(name),
      state: 'exited',
      running: false,
      restart_count: 5,
    });
    await h.app.statusReconciler.tickNow();

    // The restart between the two settled polls is a crash, not a fresh baseline.
    expect(await h.redis.zcard(`crashes:${stoppedId}`)).toBe(1);
  });

  it('falls back to per-server inspects, at most INSPECT_CONCURRENCY at once, for a bridge without the batch RPC', async () => {
    const count = INSPECT_CONCURRENCY * 3;
    await seedServers(count, 'running');
    h.bridge.containerInspectBatch = async () => {
      throw new BridgeError('invalid_args', 'unknown method: container_inspect_batch');
    };
    let active = 0;
    let peak = 0;
    let calls = 0;
    h.bridge.containerInspect = async ({ name }) => {
      calls++;
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 15));
      active--;
      return runningInspect(name);
    };

    await h.app.statusReconciler.tickNow();

    expect(calls).toBe(count);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(INSPECT_CONCURRENCY);
  });

  it('clears the tick budget timer once the tick finishes', async () => {
    await seedServers(1, 'running');
    const budgetTimers: unknown[] = [];
    const realSetTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      handler: () => void,
      delay?: number,
      ...args: unknown[]
    ) => {
      const timer = realSetTimeout(handler, delay, ...args);
      if (delay === TICK_BUDGET_MS) budgetTimers.push(timer);
      return timer;
    }) as typeof setTimeout);
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');

    await h.app.statusReconciler.tickNow();

    expect(budgetTimers).toHaveLength(1);
    expect(clearTimeoutSpy).toHaveBeenCalledWith(budgetTimers[0]);
  });

  it('keeps the tick in flight until its work settles, so the next tick does not re-inspect', async () => {
    await seedServers(1, 'running');
    const realSetTimeout = globalThis.setTimeout;
    // Make the tick budget fire immediately instead of after 12 s.
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      handler: () => void,
      delay?: number,
      ...args: unknown[]
    ) =>
      realSetTimeout(handler, delay === TICK_BUDGET_MS ? 0 : delay, ...args)) as typeof setTimeout);
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let batchCalls = 0;
    h.bridge.containerInspectBatch = async ({ names }) => {
      batchCalls++;
      await gate;
      return { containers: names.map(runningInspect) };
    };

    await h.app.statusReconciler.tickNow();
    expect((await h.app.statusReconciler.stats()).last_tick_budget_exceeded).toBe(true);
    await h.app.statusReconciler.tickNow();
    expect(batchCalls).toBe(1);

    release();
    await vi.waitFor(async () => {
      await h.app.statusReconciler.tickNow();
      expect(batchCalls).toBe(2);
    });
  });
});
