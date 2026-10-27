import { randomUUID } from 'node:crypto';
import {
  auditLog,
  players,
  roles,
  serverCredentials,
  serverSettings,
  servers,
} from '@squad/db/schema';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { invalidatePermissionCache } from '../../src/lib/rbac.js';
import { relaunchSidecar } from '../../src/lib/rnsquadjs.js';
import {
  assertAuditRow,
  buildIntegrationApp,
  type FakeBridge,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from './harness.js';

type ContainerInspectResult = Awaited<ReturnType<FakeBridge['containerInspect']>>;

/** A containerInspect stub answering the given fields; the rest are Docker's idle defaults. */
function inspectReturning(fields: Partial<ContainerInspectResult>): FakeBridge['containerInspect'] {
  return async ({ name }) => ({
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
    ...fields,
  });
}

// Stub relaunchSidecar (real fs writes under /run, redis/bridge) so route tests assert only the call
// contract: invoked on success, non-fatal on failure. Its own behaviour is covered in lib/rnsquadjs.test.
vi.mock('../../src/lib/rnsquadjs.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/rnsquadjs.js')>()),
  relaunchSidecar: vi.fn().mockResolvedValue({ containerId: 'rnsquadjs-test', mode: 'shadow' }),
}));

const OWNER_STEAM_ID = 76561198000000999n;

const createBody = {
  display_name: 'Test Server',
  slug: 'test-server',
  description: 'integration fixture',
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
let ownerRoleId: string;

// One app + database per file. Tests reuse the same slug and ports and some
// read `servers` unfiltered, so each one starts with no servers (deleting
// cascades to settings, credentials and config history), the default fake
// bridge (tests swap its methods in place) and the owner back on Owner.
beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: OWNER_STEAM_ID },
    seedOwnerGuard: true,
    bridge: makeFakeBridge(),
  });
  const [ownerRole] = await h.db
    .select({ id: roles.id })
    .from(roles)
    .where(and(eq(roles.name, 'Owner'), eq(roles.isSystemRole, true)))
    .limit(1);
  if (!ownerRole) throw new Error('Owner role missing');
  ownerRoleId = ownerRole.id;
});

afterAll(async () => {
  await h?.cleanup();
});

beforeEach(async () => {
  vi.mocked(relaunchSidecar).mockClear();
  Object.assign(h.bridge, makeFakeBridge());
  await h.db.delete(servers);
  await h.db
    .update(players)
    .set({ roleId: ownerRoleId })
    .where(eq(players.steamId64, OWNER_STEAM_ID));
  invalidatePermissionCache(h.seed.ownerPlayerId!);
});

async function login(): Promise<string> {
  return loginAsOwner(h);
}

describe('GET /api/v1/servers', () => {
  it('returns empty list for a fresh org', async () => {
    const cookie = await login();
    const resp = await h.app.inject({
      method: 'GET',
      url: '/api/v1/servers',
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    expect(resp.json()).toEqual({ items: [], total: 0 });
  });

  it('merges rcon:status Redis key into the response', async () => {
    const cookie = await login();
    const create = await h.app.inject({
      method: 'POST',
      url: '/api/v1/servers',
      headers: { cookie },
      payload: createBody,
    });
    expect(create.statusCode).toBe(201);
    const { id } = create.json<{ id: string }>();
    await h.redis.set(
      `rcon:status:${id}`,
      JSON.stringify({
        state: 'connected',
        player_count: 42,
        last_poll_at: '2026-04-23T00:00:00Z',
      }),
    );

    const resp = await h.app.inject({
      method: 'GET',
      url: '/api/v1/servers',
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    const body = resp.json<{
      items: Array<{ id: string; rcon_state: string; player_count: number }>;
    }>();
    expect(body.items).toHaveLength(1);
    expect(body.items[0]?.rcon_state).toBe('connected');
    expect(body.items[0]?.player_count).toBe(42);
  });
});

describe('POST /api/v1/servers', () => {
  it('inserts server + settings + credentials rows and writes audit row', async () => {
    const cookie = await login();
    // Every test in this file writes server.create rows into the shared,
    // append-only audit_log; the audit context records the user agent, so a
    // unique one identifies this request's own row.
    const userAgent = `servers-create-audit-${randomUUID()}`;
    const resp = await h.app.inject({
      method: 'POST',
      url: '/api/v1/servers',
      headers: { cookie, 'user-agent': userAgent },
      payload: createBody,
    });
    expect(resp.statusCode).toBe(201);
    const { id } = resp.json<{ id: string }>();

    const [s] = await h.db.select().from(servers).where(eq(servers.id, id));
    expect(s?.status).toBe('pending');
    expect(s?.displayName).toBe('Test Server');

    const [settings] = await h.db
      .select()
      .from(serverSettings)
      .where(eq(serverSettings.serverId, id));
    expect(settings?.gamePort).toBe(7787);
    expect(settings?.maxPlayers).toBe(80);

    const [creds] = await h.db
      .select()
      .from(serverCredentials)
      .where(eq(serverCredentials.serverId, id));
    expect(creds?.rconPort).toBe(21114);
    expect(creds?.rconPasswordEncrypted).toBeTruthy();
    // rcon_host must be NULL so per-service RCON_HOST_DEFAULT (api vs
    // worker-rcon) decides the actual dial target at connect time. See
    // docs/bridge-protocol + resolveRconHost in shared-config.
    expect(creds?.rconHost).toBeNull();

    // The POST /servers route has no :id in the URL, so `extractTargetId` in
    // audit plugin returns null; we assert action+resource only here.
    await vi.waitFor(async () => {
      const rows = await h.db
        .select({ id: auditLog.id })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.actionType, 'server.create'),
            eq(auditLog.targetType, 'server'),
            sql`${auditLog.context}->>'userAgent' = ${userAgent}`,
          ),
        );
      expect(rows).toHaveLength(1);
    });
  });

  it('rejects a body missing required fields with 400/422', async () => {
    const cookie = await login();
    const resp = await h.app.inject({
      method: 'POST',
      url: '/api/v1/servers',
      headers: { cookie },
      payload: { display_name: 'Bad' },
    });
    expect([400, 422]).toContain(resp.statusCode);
  });

  it('rejects a body with duplicate ports within the same server with 400/422', async () => {
    const cookie = await login();
    const resp = await h.app.inject({
      method: 'POST',
      url: '/api/v1/servers',
      headers: { cookie },
      payload: { ...createBody, slug: 'dup-ports-test', query_port: createBody.game_port },
    });
    expect([400, 422]).toContain(resp.statusCode);
  });

  it('rejects a multihome that is not an IP literal with 400/422 and creates nothing (#52)', async () => {
    const cookie = await login();
    const resp = await h.app.inject({
      method: 'POST',
      url: '/api/v1/servers',
      headers: { cookie },
      payload: { ...createBody, slug: 'multihome-flag-test', multihome: '0.0.0.0 -SomeFlag' },
    });
    expect([400, 422]).toContain(resp.statusCode);
    const rows = await h.db
      .select({ id: servers.id })
      .from(servers)
      .where(eq(servers.slug, 'multihome-flag-test'));
    expect(rows).toHaveLength(0);
  });

  it('rejects creating a server whose port collides with an existing server with 409 port_conflict', async () => {
    const cookie = await login();
    const first = await h.app.inject({
      method: 'POST',
      url: '/api/v1/servers',
      headers: { cookie },
      payload: { ...createBody, slug: 'port-collision-a' },
    });
    expect(first.statusCode).toBe(201);

    const second = await h.app.inject({
      method: 'POST',
      url: '/api/v1/servers',
      headers: { cookie },
      payload: {
        ...createBody,
        slug: 'port-collision-b',
        game_port: createBody.game_port,
        query_port: 27166,
        beacon_port: 15001,
        rcon_port: 21115,
      },
    });
    expect(second.statusCode).toBe(409);
    expect(second.json()).toEqual({
      error: 'port_conflict',
      message: 'One or more ports are already in use by another server.',
    });
  });

  it('lets exactly one of several concurrent creates with the same ports win (#337)', async () => {
    const cookie = await login();
    const responses = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        h.app.inject({
          method: 'POST',
          url: '/api/v1/servers',
          headers: { cookie },
          payload: { ...createBody, slug: `port-race-${i}` },
        }),
      ),
    );
    const codes = responses.map((r) => r.statusCode).sort();
    expect(codes).toEqual([201, 409, 409, 409, 409, 409]);
    const rows = await h.db
      .select({ id: serverSettings.serverId })
      .from(serverSettings)
      .where(eq(serverSettings.gamePort, createBody.game_port));
    expect(rows).toHaveLength(1);
  });

  it('creates a second server with distinct, non-colliding ports (control)', async () => {
    const cookie = await login();
    const first = await h.app.inject({
      method: 'POST',
      url: '/api/v1/servers',
      headers: { cookie },
      payload: { ...createBody, slug: 'no-collision-a' },
    });
    expect(first.statusCode).toBe(201);

    const second = await h.app.inject({
      method: 'POST',
      url: '/api/v1/servers',
      headers: { cookie },
      payload: {
        ...createBody,
        slug: 'no-collision-b',
        game_port: 7789,
        query_port: 27167,
        beacon_port: 15001,
        rcon_port: 21115,
      },
    });
    expect(second.statusCode).toBe(201);
  });

  it.each([
    ['game_port', { game_port: 7788, query_port: 27200, beacon_port: 15002, rcon_port: 21116 }],
    ['query_port', { game_port: 7800, query_port: 27166, beacon_port: 15002, rcon_port: 21116 }],
    [
      'game_port below',
      { game_port: 7786, query_port: 27200, beacon_port: 15002, rcon_port: 21116 },
    ],
  ])(
    'rejects a server whose %s sits next to the implicit port Squad opens on another server (#217 L4)',
    async (_name, ports) => {
      const cookie = await login();
      const first = await h.app.inject({
        method: 'POST',
        url: '/api/v1/servers',
        headers: { cookie },
        payload: { ...createBody, slug: 'implicit-port-a' },
      });
      expect(first.statusCode).toBe(201);

      const second = await h.app.inject({
        method: 'POST',
        url: '/api/v1/servers',
        headers: { cookie },
        payload: { ...createBody, slug: 'implicit-port-b', ...ports },
      });
      expect(second.statusCode).toBe(409);
      expect(second.json()).toMatchObject({ error: 'port_conflict' });
    },
  );
});

describe('GET /api/v1/servers/:id', () => {
  it('returns 404 for unknown id', async () => {
    const cookie = await login();
    const resp = await h.app.inject({
      method: 'GET',
      url: '/api/v1/servers/019e0000-0000-7000-8000-000000000000',
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(404);
  });

  it('returns the full server shape when the row exists', async () => {
    const cookie = await login();
    const create = await h.app.inject({
      method: 'POST',
      url: '/api/v1/servers',
      headers: { cookie },
      payload: createBody,
    });
    const { id } = create.json<{ id: string }>();
    const resp = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    const body = resp.json<{
      server: { id: string; display_name: string; status: string };
      settings: { game_port: number } | null;
      rcon_status: { state: string };
    }>();
    expect(body.server.id).toBe(id);
    expect(body.server.display_name).toBe('Test Server');
    expect(body.settings?.game_port).toBe(7787);
    expect(body.rcon_status.state).toBe('not_polled');
  });
});

/**
 * Records the container id a finished install writes: start and restart refuse a
 * `pending` or `failed` server that has none (`server_not_installed`).
 */
async function markInstalled(id: string): Promise<void> {
  await h.db.update(servers).set({ containerId: 'installed-container' }).where(eq(servers.id, id));
}

describe('POST /api/v1/servers/:id/start', () => {
  it('calls container_run via the bridge and flips status to starting', async () => {
    let ran = false;
    h.bridge.containerRun = async () => {
      ran = true;
      return { container_id: 'abc', status: 'started' };
    };
    h.bridge.containerInspect = inspectReturning({ state: 'not_found' });
    const cookie = await login();
    const { id } = (
      await h.app.inject({
        method: 'POST',
        url: '/api/v1/servers',
        headers: { cookie },
        payload: createBody,
      })
    ).json<{ id: string }>();
    await markInstalled(id);

    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${id}/start`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    expect(resp.json()).toEqual({ status: 'starting' });
    expect(ran).toBe(true);

    const [row] = await h.db.select().from(servers).where(eq(servers.id, id));
    expect(row?.status).toBe('starting');
    await assertAuditRow(h, { action: 'server.start', resource: 'server', targetId: id });
  });

  it('short-circuits when the container is already running', async () => {
    h.bridge.containerInspect = inspectReturning({ running: true, state: 'running' });
    const cookie = await login();
    const { id } = (
      await h.app.inject({
        method: 'POST',
        url: '/api/v1/servers',
        headers: { cookie },
        payload: createBody,
      })
    ).json<{ id: string }>();
    await markInstalled(id);
    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${id}/start`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    expect(resp.json()).toEqual({ status: 'running', note: 'already running' });
  });

  it('does not mark a server soft-deleted during the inspect round-trip as running', async () => {
    const cookie = await login();
    const { id } = (
      await h.app.inject({
        method: 'POST',
        url: '/api/v1/servers',
        headers: { cookie },
        payload: { ...createBody, slug: 'start-deleted-race' },
      })
    ).json<{ id: string }>();
    await markInstalled(id);
    const runningContainer = inspectReturning({ running: true, state: 'running' });
    // The operator deletes the server while the start route inspects its container.
    h.bridge.containerInspect = async (args) => {
      await h.db
        .update(servers)
        .set({ status: 'stopped', deletedAt: new Date() })
        .where(eq(servers.id, id));
      return runningContainer(args);
    };

    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${id}/start`,
      headers: { cookie },
    });

    expect(resp.statusCode).toBe(200);
    const [row] = await h.db.select().from(servers).where(eq(servers.id, id));
    expect(row?.status).toBe('stopped');
  });

  it('relaunches the rnsquadjs sidecar after the squad container starts', async () => {
    h.bridge.containerInspect = inspectReturning({ state: 'not_found' });
    const cookie = await login();
    const { id } = (
      await h.app.inject({
        method: 'POST',
        url: '/api/v1/servers',
        headers: { cookie },
        payload: { ...createBody, slug: 'start-relaunch-sidecar' },
      })
    ).json<{ id: string }>();
    await markInstalled(id);

    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${id}/start`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    expect(relaunchSidecar).toHaveBeenCalledWith(expect.anything(), id);
  });

  it('aborts and reverts status when a depot update acquires the lock during the containerInspect round-trip (#20 follow-up)', async () => {
    // Simulates the race the initial isDepotUpdating() check alone missed:
    // a depot update lands strictly between that first check and the eager
    // status flip below (modeled here as landing during the bridge's
    // containerInspect network round-trip).
    h.bridge.containerInspect = async () => {
      await h.redis.set('depot:updating', new Date().toISOString(), 'EX', 3600, 'NX');
      return { state: 'not_found' };
    };
    let ran = false;
    h.bridge.containerRun = async () => {
      ran = true;
      return { container_id: 'abc' };
    };
    const cookie = await login();
    const { id } = (
      await h.app.inject({
        method: 'POST',
        url: '/api/v1/servers',
        headers: { cookie },
        payload: { ...createBody, slug: 'start-depot-race' },
      })
    ).json<{ id: string }>();
    await markInstalled(id);
    const [before] = await h.db.select().from(servers).where(eq(servers.id, id));

    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${id}/start`,
      headers: { cookie },
    });

    expect(resp.statusCode).toBe(409);
    expect(resp.json()).toEqual({ error: 'depot_update_in_progress' });
    expect(ran).toBe(false);
    const [after] = await h.db.select().from(servers).where(eq(servers.id, id));
    expect(after?.status).toBe(before?.status);

    await h.redis.del('depot:updating');
  });

  it('still returns 200 when the sidecar relaunch rejects', async () => {
    h.bridge.containerInspect = inspectReturning({ state: 'not_found' });
    vi.mocked(relaunchSidecar).mockRejectedValueOnce(new Error('rnsquadjs image missing'));
    const cookie = await login();
    const { id } = (
      await h.app.inject({
        method: 'POST',
        url: '/api/v1/servers',
        headers: { cookie },
        payload: { ...createBody, slug: 'start-relaunch-reject' },
      })
    ).json<{ id: string }>();
    await markInstalled(id);

    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${id}/start`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    expect(resp.json()).toEqual({ status: 'starting' });
  });
});

describe('launch settings reach an existing container (#30, finding #320)', () => {
  type RunParams = Parameters<IntegrationHarness['bridge']['containerRun']>[0];

  async function createServerWithStoppedContainer(slug: string) {
    const calls: string[] = [];
    const runs: RunParams[] = [];
    h.bridge.containerInspect = async () => ({ state: 'exited', running: false });
    h.bridge.containerStart = async ({ name }) => {
      calls.push(`start:${name}`);
      return { status: 'ok' };
    };
    h.bridge.containerStop = async ({ name }) => {
      calls.push(`stop:${name}`);
      return { status: 'ok' };
    };
    h.bridge.containerRm = async ({ name }) => {
      calls.push(`rm:${name}`);
      return { status: 'ok' };
    };
    h.bridge.containerRun = async (params) => {
      calls.push(`run:${params.server_id}`);
      runs.push(params);
      return { container_id: 'recreated' };
    };
    const cookie = await login();
    const { id } = (
      await h.app.inject({
        method: 'POST',
        url: '/api/v1/servers',
        headers: { cookie },
        payload: { ...createBody, slug },
      })
    ).json<{ id: string }>();
    await h.db.update(servers).set({ status: 'stopped' }).where(eq(servers.id, id));
    const settingsResp = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${id}/settings`,
      headers: { cookie },
      payload: { game_port: 7797, rcon_port: 21124, max_players: 64, tickrate: 40 },
    });
    expect(settingsResp.statusCode).toBe(200);
    return { id, cookie, calls, runs };
  }

  it('POST /start recreates a stopped container with the current settings', async () => {
    const { id, cookie, calls, runs } = await createServerWithStoppedContainer('recreate-start');

    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${id}/start`,
      headers: { cookie },
    });

    expect(resp.statusCode).toBe(200);
    expect(calls).toEqual([`rm:squad-${id}`, `run:${id}`]);
    expect(runs[0]).toMatchObject({
      game_port: 7797,
      rcon_port: 21124,
      max_players: 64,
      tickrate: 40,
    });
  });

  it('POST /restart recreates the container with the current settings', async () => {
    const { id, cookie, calls, runs } = await createServerWithStoppedContainer('recreate-restart');

    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${id}/restart`,
      headers: { cookie },
    });

    expect(resp.statusCode).toBe(200);
    expect(calls).toEqual([`stop:squad-${id}`, `rm:squad-${id}`, `run:${id}`]);
    expect(runs[0]).toMatchObject({ game_port: 7797, max_players: 64, tickrate: 40 });
  });

  // a server without limits must start exactly as before; the limit
  // fields are left out of the request, not sent as null.
  it('starts a server without limits with no limit fields in container_run', async () => {
    const { id, cookie, runs } = await createServerWithStoppedContainer('limits-none');

    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${id}/start`,
      headers: { cookie },
    });

    expect(resp.statusCode).toBe(200);
    for (const field of ['memory_mb', 'memory_reservation_mb', 'pids_limit']) {
      expect(runs[0], field).not.toHaveProperty(field);
    }
  });

  it('recreates the container with the saved resource limits on start and restart', async () => {
    const { id, cookie, runs } = await createServerWithStoppedContainer('limits-applied');
    const put = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${id}/settings`,
      headers: { cookie },
      payload: { memory_max_mb: 8192, memory_high_mb: 6144, pids_limit: 2048 },
    });
    expect(put.statusCode).toBe(200);
    const limits = { memory_mb: 8192, memory_reservation_mb: 6144, pids_limit: 2048 };

    await h.app.inject({ method: 'POST', url: `/api/v1/servers/${id}/start`, headers: { cookie } });
    expect(runs[0]).toMatchObject(limits);

    await h.db.update(servers).set({ status: 'stopped' }).where(eq(servers.id, id));
    await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${id}/restart`,
      headers: { cookie },
    });
    expect(runs[1]).toMatchObject(limits);
  });

  it('applies a changed limit on the next restart and drops a cleared one', async () => {
    const { id, cookie, runs } = await createServerWithStoppedContainer('limits-changed');
    const put = (payload: object) =>
      h.app.inject({
        method: 'PUT',
        url: `/api/v1/servers/${id}/settings`,
        headers: { cookie },
        payload,
      });
    const restart = async () => {
      await h.db.update(servers).set({ status: 'stopped' }).where(eq(servers.id, id));
      return h.app.inject({
        method: 'POST',
        url: `/api/v1/servers/${id}/restart`,
        headers: { cookie },
      });
    };

    await put({ pids_limit: 1024 });
    expect((await restart()).statusCode).toBe(200);
    expect(runs[0]).toMatchObject({ pids_limit: 1024 });

    await put({ pids_limit: 4096, memory_max_mb: 4096 });
    expect((await restart()).statusCode).toBe(200);
    expect(runs[1]).toMatchObject({ pids_limit: 4096, memory_mb: 4096 });

    await put({ pids_limit: null, memory_max_mb: null });
    expect((await restart()).statusCode).toBe(200);
    expect(runs[2]).not.toHaveProperty('pids_limit');
    expect(runs[2]).not.toHaveProperty('memory_mb');
  });
});

describe('POST /api/v1/servers/:id/stop', () => {
  it('calls container_stop and transitions to stopping when no creds are present', async () => {
    let stopped = false;
    h.bridge.containerStop = async () => {
      stopped = true;
      return { status: 'ok' };
    };
    const cookie = await login();
    const { id } = (
      await h.app.inject({
        method: 'POST',
        url: '/api/v1/servers',
        headers: { cookie },
        payload: createBody,
      })
    ).json<{ id: string }>();
    // Remove credentials so the stop route skips the 15 s graceful RCON path.
    await h.db.delete(serverCredentials).where(eq(serverCredentials.serverId, id));

    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${id}/stop`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    expect(resp.json()).toEqual({ status: 'stopping' });
    expect(stopped).toBe(true);
    const [row] = await h.db.select().from(servers).where(eq(servers.id, id));
    expect(row?.status).toBe('stopping');
    await assertAuditRow(h, { action: 'server.stop', resource: 'server', targetId: id });
  });

  it('writes status=starting BEFORE calling container_run/start so a crash leaves a recoverable state', async () => {
    const cookie = await login();
    h.bridge.containerInspect = inspectReturning({ state: 'not_found' });
    let statusAtRunCall: string | null = null;
    h.bridge.containerRun = async () => {
      const [row] = await h.db.select().from(servers);
      statusAtRunCall = row?.status ?? null;
      return { container_id: 'abc', status: 'started' };
    };
    const { id } = (
      await h.app.inject({
        method: 'POST',
        url: '/api/v1/servers',
        headers: { cookie },
        payload: { ...createBody, slug: 'eager-start-test' },
      })
    ).json<{ id: string }>();
    await markInstalled(id);
    void id;
    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${id}/start`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    expect(statusAtRunCall).toBe('starting');
  });

  it('writes status=stopping BEFORE calling container_stop so a crash mid-stop leaves a recoverable state', async () => {
    const cookie = await login();
    const { id } = (
      await h.app.inject({
        method: 'POST',
        url: '/api/v1/servers',
        headers: { cookie },
        payload: createBody,
      })
    ).json<{ id: string }>();
    await h.db.delete(serverCredentials).where(eq(serverCredentials.serverId, id));
    await h.db
      .update(servers)
      .set({ status: 'running', updatedAt: new Date() })
      .where(eq(servers.id, id));

    let statusAtStopCall: string | null = null;
    h.bridge.containerStop = async () => {
      const [row] = await h.db.select().from(servers).where(eq(servers.id, id));
      statusAtStopCall = row?.status ?? null;
      return { status: 'ok' };
    };

    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${id}/stop`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    expect(statusAtStopCall).toBe('stopping');
  });

  it('skips the 15 s shutdown wait when the AdminBroadcast could not be delivered (finding #340)', async () => {
    const containerStop = vi.fn(async () => ({ status: 'ok' }));
    h.bridge.containerStop = containerStop;
    const cookie = await login();
    const { id } = (
      await h.app.inject({
        method: 'POST',
        url: '/api/v1/servers',
        headers: { cookie },
        payload: { ...createBody, slug: 'stop-broadcast-failed' },
      })
    ).json<{ id: string }>();
    // Nothing listens on this RCON endpoint, so the broadcast fails and nobody was warned.
    await h.db
      .update(serverCredentials)
      .set({ rconHost: '127.0.0.1', rconPort: 1 })
      .where(eq(serverCredentials.serverId, id));

    const startedAt = Date.now();
    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${id}/stop`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    expect(Date.now() - startedAt).toBeLessThan(10_000);
    expect(containerStop).toHaveBeenCalledWith({ name: `squad-${id}`, timeout_sec: 60 });
  }, 20_000);

  it('stops the rnsquadjs sidecar alongside the squad container', async () => {
    const containerStop = vi.fn(async () => ({ status: 'ok' }));
    h.bridge.containerStop = containerStop;
    const cookie = await login();
    const { id } = (
      await h.app.inject({
        method: 'POST',
        url: '/api/v1/servers',
        headers: { cookie },
        payload: { ...createBody, slug: 'stop-sidecar-test' },
      })
    ).json<{ id: string }>();
    await h.db.delete(serverCredentials).where(eq(serverCredentials.serverId, id));

    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${id}/stop`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    expect(containerStop).toHaveBeenCalledWith({ name: `squad-${id}`, timeout_sec: 60 });
    expect(containerStop).toHaveBeenCalledWith({ name: `rnsquadjs-${id}`, timeout_sec: 30 });
  });

  it('still returns 200 when the sidecar stop rejects', async () => {
    const containerStop = vi.fn(async ({ name }: { name: string }) => {
      if (name.startsWith('rnsquadjs-')) throw new Error('sidecar gone');
      return { status: 'ok' };
    });
    h.bridge.containerStop = containerStop;
    const cookie = await login();
    const { id } = (
      await h.app.inject({
        method: 'POST',
        url: '/api/v1/servers',
        headers: { cookie },
        payload: { ...createBody, slug: 'stop-sidecar-reject' },
      })
    ).json<{ id: string }>();
    await h.db.delete(serverCredentials).where(eq(serverCredentials.serverId, id));

    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${id}/stop`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    expect(resp.json()).toEqual({ status: 'stopping' });
  });
});

describe('POST /api/v1/servers/:id/restart', () => {
  it('issues stop+recreate via bridge and flips status to starting', async () => {
    // Restart recreates the container so settings changed
    // since it was created take effect; containerStart is never used.
    let startCalls = 0;
    let runCalls = 0;
    h.bridge.containerStart = async () => {
      startCalls++;
      return { status: 'ok' };
    };
    h.bridge.containerRun = async () => {
      runCalls++;
      return { container_id: 'restarted' };
    };
    const cookie = await login();
    const { id } = (
      await h.app.inject({
        method: 'POST',
        url: '/api/v1/servers',
        headers: { cookie },
        payload: createBody,
      })
    ).json<{ id: string }>();
    await markInstalled(id);
    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${id}/restart`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    expect(resp.json()).toEqual({ status: 'restarting' });
    expect(runCalls).toBe(1);
    expect(startCalls).toBe(0);
    await assertAuditRow(h, { action: 'server.restart', resource: 'server', targetId: id });
  });

  it('relaunches the rnsquadjs sidecar after the squad container restarts', async () => {
    const cookie = await login();
    const { id } = (
      await h.app.inject({
        method: 'POST',
        url: '/api/v1/servers',
        headers: { cookie },
        payload: { ...createBody, slug: 'restart-relaunch-sidecar' },
      })
    ).json<{ id: string }>();
    await markInstalled(id);

    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${id}/restart`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    expect(relaunchSidecar).toHaveBeenCalledWith(expect.anything(), id);
  });

  it('still returns 200 when the sidecar relaunch rejects on restart', async () => {
    vi.mocked(relaunchSidecar).mockRejectedValueOnce(new Error('rnsquadjs image missing'));
    const cookie = await login();
    const { id } = (
      await h.app.inject({
        method: 'POST',
        url: '/api/v1/servers',
        headers: { cookie },
        payload: { ...createBody, slug: 'restart-relaunch-reject' },
      })
    ).json<{ id: string }>();
    await markInstalled(id);

    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${id}/restart`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    expect(resp.json()).toEqual({ status: 'restarting' });
  });
});

// Regression: restart swallowed a failed container_stop and
// then called container_start, which is a no-op on a still-running container
// and throws on a removed one.
describe('POST /api/v1/servers/:id/restart — container state', () => {
  async function createServer(cookie: string, slug: string): Promise<string> {
    const resp = await h.app.inject({
      method: 'POST',
      url: '/api/v1/servers',
      headers: { cookie },
      payload: { ...createBody, slug },
    });
    const { id } = resp.json<{ id: string }>();
    await markInstalled(id);
    return id;
  }

  it('recreates a missing container with container_run instead of failing', async () => {
    const runs: string[] = [];
    let startCalls = 0;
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
    h.bridge.containerRun = async ({ server_id }) => {
      runs.push(String(server_id));
      return { container_id: 'fake-container-id', status: 'started' };
    };
    h.bridge.containerStart = async () => {
      startCalls++;
      throw new Error('No such container');
    };
    const cookie = await login();
    const id = await createServer(cookie, 'restart-missing-container');

    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${id}/restart`,
      headers: { cookie },
    });

    expect(resp.statusCode).toBe(200);
    expect(resp.json()).toEqual({ status: 'restarting' });
    expect(runs).toEqual([id]);
    expect(startCalls).toBe(0);
  });

  it('answers 502 container_stop_failed when the container is still running after a failed stop', async () => {
    let startCalls = 0;
    h.bridge.containerStop = async () => {
      throw new Error('bridge call container_stop timed out');
    };
    h.bridge.containerStart = async () => {
      startCalls++;
      return { status: 'ok' };
    };
    const cookie = await login();
    const id = await createServer(cookie, 'restart-stop-failed');
    await h.db.update(servers).set({ status: 'running' }).where(eq(servers.id, id));

    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${id}/restart`,
      headers: { cookie },
    });

    expect(resp.statusCode).toBe(502);
    expect(resp.json()).toMatchObject({ error: 'container_stop_failed' });
    expect(startCalls).toBe(0);
    const [row] = await h.db
      .select({ status: servers.status })
      .from(servers)
      .where(eq(servers.id, id));
    expect(row?.status).toBe('running');
  });
});

// Regression: a taken slug on the container-server create
// route fell through to a 500 carrying the driver's constraint message.
describe('POST /api/v1/servers — slug already in use', () => {
  it('answers 409 slug_in_use', async () => {
    const cookie = await login();
    const first = await h.app.inject({
      method: 'POST',
      url: '/api/v1/servers',
      headers: { cookie },
      payload: { ...createBody, slug: 'slug-taken' },
    });
    expect(first.statusCode).toBe(201);

    const second = await h.app.inject({
      method: 'POST',
      url: '/api/v1/servers',
      headers: { cookie },
      payload: {
        ...createBody,
        slug: 'slug-taken',
        game_port: 7797,
        query_port: 27175,
        beacon_port: 15010,
        rcon_port: 21124,
      },
    });
    expect(second.statusCode).toBe(409);
    expect(second.json()).toMatchObject({ error: 'slug_in_use' });
    expect(second.body).not.toContain('duplicate key');
  });
});

describe('DELETE /api/v1/servers/:id', () => {
  it('preserves config_versions history (soft-delete) and appends backup-marker rows', async () => {
    const cookie = await login();
    const { id } = (
      await h.app.inject({
        method: 'POST',
        url: '/api/v1/servers',
        headers: { cookie },
        payload: createBody,
      })
    ).json<{ id: string }>();
    await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${id}/configs/Admins.cfg`,
      headers: { cookie },
      payload: { content: 'v1', message: 'a' },
    });
    await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${id}/configs/Admins.cfg`,
      headers: { cookie },
      payload: { content: 'v2', message: 'b' },
    });
    const { configVersions } = await import('@squad/db/schema');
    const before = await h.db.select().from(configVersions).where(eq(configVersions.serverId, id));
    expect(before.length).toBeGreaterThanOrEqual(2);

    const resp = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/servers/${id}`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);

    const [srv] = await h.db.select().from(servers).where(eq(servers.id, id));
    expect(srv?.deletedAt).not.toBeNull();
    const after = await h.db.select().from(configVersions).where(eq(configVersions.serverId, id));
    expect(after.length).toBeGreaterThan(before.length);
  });

  it('soft-deletes the row, calls container_rm, and writes audit', async () => {
    let removed = false;
    h.bridge.containerRm = async () => {
      removed = true;
      return { status: 'ok' };
    };
    const cookie = await login();
    const { id } = (
      await h.app.inject({
        method: 'POST',
        url: '/api/v1/servers',
        headers: { cookie },
        payload: createBody,
      })
    ).json<{ id: string }>();
    h.bridge.files.set(
      `/var/lib/squad-panel/configs/${id}/ServerConfig/Admins.cfg`,
      Buffer.from('Admin=76561198000000999:Owner\n', 'utf-8'),
    );
    const resp = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/servers/${id}`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    const body = resp.json() as { ok: boolean; container_removed: boolean };
    expect(body.ok).toBe(true);
    expect(body.container_removed).toBe(true);
    expect(removed).toBe(true);
    const [row] = await h.db.select().from(servers).where(eq(servers.id, id));
    expect(row?.deletedAt).not.toBeNull();
    expect(row?.deletedByPlayerId).toBe(h.seed.ownerPlayerId);
    await assertAuditRow(h, { action: 'server.delete', resource: 'server', targetId: id });
  });
});

describe('RBAC enforcement on /api/v1/servers', () => {
  it('viewer role cannot create servers', async () => {
    const ownerCookie = await login();
    const viewerRoleRows = await h.db
      .select({ id: roles.id })
      .from(roles)
      .where(eq(roles.name, 'Viewer'))
      .limit(1);
    const viewerRoleId = viewerRoleRows[0]?.id;
    if (!viewerRoleId || !h.seed.ownerSteamId64) throw new Error('roles missing');
    await h.db
      .update(players)
      .set({ roleId: viewerRoleId })
      .where(eq(players.steamId64, h.seed.ownerSteamId64));
    if (!h.seed.ownerPlayerId)
      throw new Error('seed owner missing; pass seedOwner to buildIntegrationApp');
    invalidatePermissionCache(h.seed.ownerPlayerId);

    const cookie = await login();
    const resp = await h.app.inject({
      method: 'POST',
      url: '/api/v1/servers',
      headers: { cookie },
      payload: createBody,
    });
    expect(resp.statusCode).toBe(403);
    // Owner cookie should still fail too because the permission cache was
    // refreshed on the second login; at worst both are 403.
    expect(ownerCookie.length).toBeGreaterThan(0);
  });
});
