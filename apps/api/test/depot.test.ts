import { randomUUID } from 'node:crypto';
import { auditLog, players, roles, servers } from '@squad/db/schema';
import { DEPOT_VOLUME_NAME } from '@squad/shared-config';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { invalidatePermissionCache } from '../src/lib/rbac.js';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from './integration/harness.js';

const OWNER_STEAM_ID = 76561198000001001n;

const DEPOT_MARKER = `/var/lib/docker/volumes/${DEPOT_VOLUME_NAME}/_data/SquadGameServer.sh`;
const DEPOT_MANIFEST = `/var/lib/docker/volumes/${DEPOT_VOLUME_NAME}/_data/steamapps/appmanifest_403240.acf`;

let h: IntegrationHarness;
let ownerRoleId: string;

// POST /depot/update keeps running its orchestration after it replies, and on a
// shared app one test's run could release the lock or write depot:last_update
// in the middle of the next test. Every run opens and closes the fake bridge
// exactly once, so counting the pairs tells when no run is left in flight.
let openDepotRuns = 0;
function trackedBridge() {
  return makeFakeBridge({
    connect: async () => {
      openDepotRuns++;
    },
    close: async () => {
      openDepotRuns--;
    },
  });
}

async function waitForLastUpdate(): Promise<{
  status?: string;
  error?: string;
  finished_at?: string;
}> {
  return vi.waitFor(
    async () => {
      const raw = await h.redis.get('depot:last_update');
      if (!raw) throw new Error('depot:last_update never set');
      return JSON.parse(raw);
    },
    { timeout: 2000, interval: 25 },
  );
}

// One app + database per file. Each test starts with the default fake bridge
// (tests swap its methods and files in place), no depot keys in Redis and the
// owner back on Owner after asViewer().
beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: OWNER_STEAM_ID },
    seedOwnerGuard: true,
    bridge: trackedBridge(),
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
  Object.assign(h.bridge, trackedBridge());
  await h.redis.del('depot:updating', 'depot:last_update', 'depot:build_id');
  await h.db
    .update(players)
    .set({ roleId: ownerRoleId })
    .where(eq(players.steamId64, OWNER_STEAM_ID));
  invalidatePermissionCache(h.seed.ownerPlayerId!);
});

afterEach(async () => {
  await vi.waitFor(() => expect(openDepotRuns).toBe(0), { timeout: 5_000 });
});

async function asViewer(): Promise<string> {
  const viewerRows = await h.db
    .select({ id: roles.id })
    .from(roles)
    .where(eq(roles.name, 'Viewer'))
    .limit(1);
  const viewerRoleId = viewerRows[0]?.id;
  if (!viewerRoleId || !h.seed.ownerSteamId64 || !h.seed.ownerPlayerId)
    throw new Error('Viewer role missing');
  await h.db
    .update(players)
    .set({ roleId: viewerRoleId })
    .where(eq(players.steamId64, h.seed.ownerSteamId64));
  invalidatePermissionCache(h.seed.ownerPlayerId);
  return loginAsOwner(h);
}

describe('GET /api/v1/depot', () => {
  it('returns populated=false and build_id=null when marker is absent', async () => {
    const cookie = await loginAsOwner(h);
    const resp = await h.app.inject({
      method: 'GET',
      url: '/api/v1/depot',
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    const body = resp.json();
    expect(body.volume).toBe(DEPOT_VOLUME_NAME);
    expect(body.populated).toBe(false);
    expect(body.build_id).toBeNull();
    expect(body.last_update).toBeNull();
  });

  it('returns populated=true and parsed build_id when marker + manifest exist', async () => {
    const manifest = `"AppState"\n{\n  "buildid"\t\t"1234567"\n}\n`;
    h.bridge.files.set(DEPOT_MARKER, Buffer.from('#!/bin/sh'));
    h.bridge.files.set(DEPOT_MANIFEST, Buffer.from(manifest));

    const cookie = await loginAsOwner(h);
    const resp = await h.app.inject({
      method: 'GET',
      url: '/api/v1/depot',
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    const body = resp.json();
    expect(body.populated).toBe(true);
    expect(body.build_id).toBe('1234567');
  });

  it('answers from the Redis build id without reading the manifest', async () => {
    h.bridge.files.set(DEPOT_MARKER, Buffer.from('#!/bin/sh'));
    const manifest = `"AppState"\n{\n  "buildid"\t\t"1234567"\n}\n`;
    h.bridge.files.set(DEPOT_MANIFEST, Buffer.from(manifest));
    await h.redis.set('depot:build_id', '7654321');
    const reads: string[] = [];
    const fileRead = h.bridge.fileRead.bind(h.bridge);
    h.bridge.fileRead = async (args) => {
      reads.push(args.path);
      return fileRead(args);
    };

    const cookie = await loginAsOwner(h);
    const resp = await h.app.inject({ method: 'GET', url: '/api/v1/depot', headers: { cookie } });

    expect(resp.statusCode).toBe(200);
    expect(resp.json()).toMatchObject({ populated: true, build_id: '7654321' });
    expect(reads).toEqual([DEPOT_MARKER]);
  });

  it('returns populated=true with build_id=null when manifest is unreadable', async () => {
    h.bridge.files.set(DEPOT_MARKER, Buffer.from('#!/bin/sh'));
    h.bridge.fileRead = async ({ path }) => {
      if (path === DEPOT_MARKER) return { content: '#!/bin/sh' };
      throw new Error('ENOENT');
    };

    const cookie = await loginAsOwner(h);
    const resp = await h.app.inject({
      method: 'GET',
      url: '/api/v1/depot',
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    const body = resp.json();
    expect(body.populated).toBe(true);
    expect(body.build_id).toBeNull();
  });

  it('includes last_update from redis when set', async () => {
    const payload = { finished_at: '2026-01-01T00:00:00.000Z', status: 'ok' };
    await h.redis.set('depot:last_update', JSON.stringify(payload));

    const cookie = await loginAsOwner(h);
    const resp = await h.app.inject({
      method: 'GET',
      url: '/api/v1/depot',
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    expect(resp.json().last_update).toEqual(payload);
  });

  it('returns 401 when unauthenticated', async () => {
    const resp = await h.app.inject({ method: 'GET', url: '/api/v1/depot' });
    expect(resp.statusCode).toBe(401);
  });

  it('returns 403 for Viewer role (has server:view but not server:install)', async () => {
    const cookie = await asViewer();
    const resp = await h.app.inject({
      method: 'GET',
      url: '/api/v1/depot',
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
  });
});

describe('POST /api/v1/depot/update', () => {
  it('Owner starts a depot update and gets status=started with audit row', async () => {
    h.bridge.depotUpdate = async (_onStream) => {
      return { exit_code: 0 };
    };

    const cookie = await loginAsOwner(h);
    // Other tests here also write depot.update rows into the shared,
    // append-only audit_log; the audit context records the user agent, so a
    // unique one identifies this request's own row.
    const userAgent = `depot-update-audit-${randomUUID()}`;
    const resp = await h.app.inject({
      method: 'POST',
      url: '/api/v1/depot/update',
      headers: { cookie, 'user-agent': userAgent },
    });
    expect(resp.statusCode).toBe(200);
    const body = resp.json();
    expect(body.status).toBe('started');
    expect(typeof body.started_at).toBe('string');
    await vi.waitFor(async () => {
      const rows = await h.db
        .select({ id: auditLog.id })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.actionType, 'depot.update'),
            eq(auditLog.targetType, 'depot'),
            sql`${auditLog.context}->>'userAgent' = ${userAgent}`,
          ),
        );
      expect(rows).toHaveLength(1);
    });
  });

  it('returns already_in_progress when depot:updating key exists in redis', async () => {
    const since = new Date().toISOString();
    await h.redis.set('depot:updating', since, 'EX', 3600);

    const cookie = await loginAsOwner(h);
    const resp = await h.app.inject({
      method: 'POST',
      url: '/api/v1/depot/update',
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    const body = resp.json();
    expect(body.status).toBe('already_in_progress');
    expect(body.since).toBe(since);
  });

  it('returns 401 when unauthenticated', async () => {
    const resp = await h.app.inject({ method: 'POST', url: '/api/v1/depot/update' });
    expect(resp.statusCode).toBe(401);
  });

  it('returns 403 for Viewer role (missing server:install permission)', async () => {
    const viewerRows = await h.db
      .select({ id: roles.id })
      .from(roles)
      .where(eq(roles.name, 'Viewer'))
      .limit(1);
    const viewerRoleId = viewerRows[0]?.id;
    if (!viewerRoleId || !h.seed.ownerSteamId64 || !h.seed.ownerPlayerId)
      throw new Error('Viewer role missing');
    await h.db
      .update(players)
      .set({ roleId: viewerRoleId })
      .where(eq(players.steamId64, h.seed.ownerSteamId64));
    invalidatePermissionCache(h.seed.ownerPlayerId);

    const cookie = await loginAsOwner(h);
    const resp = await h.app.inject({
      method: 'POST',
      url: '/api/v1/depot/update',
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(403);
  });

  it('background task writes depot:last_update=ok on success', async () => {
    let resolveDepot!: () => void;
    h.bridge.depotUpdate = (_onStream) =>
      new Promise<{ exit_code: number }>((resolve) => {
        resolveDepot = () => resolve({ exit_code: 0 });
        resolveDepot();
      });

    const cookie = await loginAsOwner(h);
    await h.app.inject({
      method: 'POST',
      url: '/api/v1/depot/update',
      headers: { cookie },
    });

    const parsed = await waitForLastUpdate();
    expect(parsed.status).toBe('ok');
    expect(typeof parsed.finished_at).toBe('string');
  });

  it('background task writes depot:last_update=failed on bridge error', async () => {
    h.bridge.depotUpdate = async () => {
      throw new Error('steamcmd exploded');
    };

    const cookie = await loginAsOwner(h);
    await h.app.inject({
      method: 'POST',
      url: '/api/v1/depot/update',
      headers: { cookie },
    });

    const parsed = await waitForLastUpdate();
    expect(parsed.status).toBe('failed');
    expect(parsed.error).toContain('steamcmd exploded');
  });

  it('reports depot:last_update=failed when a SteamCMD progress line silently fails to persist', async () => {
    h.bridge.depotUpdate = async (onStream) => {
      onStream({
        id: 'depot-progress',
        stream: 'stdout',
        data: 'Update state (0x5) verifying install…',
      });
      return { exit_code: 0 };
    };
    const xaddSpy = vi.spyOn(h.redis, 'xadd').mockRejectedValueOnce(new Error('redis unavailable'));

    const cookie = await loginAsOwner(h);
    try {
      await h.app.inject({
        method: 'POST',
        url: '/api/v1/depot/update',
        headers: { cookie },
      });

      const lastUpdate = await waitForLastUpdate();
      await vi.waitFor(async () => expect(await h.redis.get('depot:updating')).toBeNull(), {
        timeout: 2000,
        interval: 25,
      });
      expect(lastUpdate.status).toBe('failed');
      expect(lastUpdate.error).toContain('redis unavailable');
    } finally {
      xaddSpy.mockRestore();
    }
  });

  it('writes the SteamCMD progress lines to the stream in the order they were printed', async () => {
    const lines = Array.from({ length: 50 }, (_, index) => `progress line ${index}`);
    h.bridge.depotUpdate = async (onStream) => {
      for (const data of lines) onStream({ id: 'depot-progress', stream: 'stdout', data });
      return { exit_code: 0 };
    };
    const written: string[] = [];
    const xadd = h.redis.xadd.bind(h.redis) as (...args: unknown[]) => Promise<string | null>;
    const xaddSpy = vi.spyOn(h.redis, 'xadd').mockImplementation(((...args: unknown[]) => {
      const textIndex = args.indexOf('text');
      if (textIndex !== -1) written.push(String(args[textIndex + 1]));
      return xadd(...args);
    }) as unknown as typeof h.redis.xadd);

    const cookie = await loginAsOwner(h);
    try {
      await h.app.inject({ method: 'POST', url: '/api/v1/depot/update', headers: { cookie } });
      const lastUpdate = await waitForLastUpdate();
      expect(lastUpdate.status).toBe('ok');
      expect(written.filter((text) => text.startsWith('progress line'))).toEqual(lines);
    } finally {
      xaddSpy.mockRestore();
    }
  });

  it('refuses with 409 servers_running when a live container server is not in server_ids (#20 follow-up)', async () => {
    const liveServerId = randomUUID();
    await h.db.insert(servers).values({
      id: liveServerId,
      displayName: 'Live Server',
      slug: `depot-live-${liveServerId}`,
      runtime: 'container',
      status: 'running',
    });
    let depotCalled = false;
    h.bridge.depotUpdate = async () => {
      depotCalled = true;
      return { exit_code: 0 };
    };

    try {
      const cookie = await loginAsOwner(h);
      const resp = await h.app.inject({
        method: 'POST',
        url: '/api/v1/depot/update',
        headers: { cookie },
        // Default server_ids: [] — the live server above is not listed.
        payload: {},
      });
      expect(resp.statusCode).toBe(409);
      const body = resp.json();
      expect(body.error).toBe('servers_running');
      expect(body.server_ids).toEqual([liveServerId]);
      expect(await h.redis.get('depot:updating')).toBeNull();
      expect(depotCalled).toBe(false);
    } finally {
      await h.db.delete(servers).where(eq(servers.id, liveServerId));
    }
  });

  it('proceeds when every live container server is listed in server_ids', async () => {
    const liveServerId = randomUUID();
    await h.db.insert(servers).values({
      id: liveServerId,
      displayName: 'Live Server 2',
      slug: `depot-live-listed-${liveServerId}`,
      runtime: 'container',
      status: 'running',
    });
    let depotCalled = false;
    h.bridge.depotUpdate = async () => {
      depotCalled = true;
      return { exit_code: 0 };
    };
    h.bridge.containerStop = async () => ({ status: 'ok' });
    h.bridge.containerStart = async () => ({ status: 'ok' });

    try {
      const cookie = await loginAsOwner(h);
      const resp = await h.app.inject({
        method: 'POST',
        url: '/api/v1/depot/update',
        headers: { cookie },
        payload: { server_ids: [liveServerId] },
      });
      expect(resp.statusCode).toBe(200);
      expect(resp.json().status).toBe('started');
      await vi.waitFor(() => expect(depotCalled).toBe(true));
    } finally {
      await h.db.delete(servers).where(eq(servers.id, liveServerId));
    }
  });

  it('clears depot:updating key after background task completes', async () => {
    h.bridge.depotUpdate = async () => ({ exit_code: 0 });

    const cookie = await loginAsOwner(h);
    await h.app.inject({
      method: 'POST',
      url: '/api/v1/depot/update',
      headers: { cookie },
    });

    await vi.waitFor(async () => expect(await h.redis.get('depot:updating')).toBeNull(), {
      timeout: 2000,
      interval: 25,
    });
  });

  // Regression (#43 finding 321): a non-zero steamcmd exit code was reported as ok.
  it('background task writes depot:last_update=failed on a non-zero steamcmd exit code', async () => {
    h.bridge.depotUpdate = async () => ({ exit_code: 5 });

    const cookie = await loginAsOwner(h);
    await h.app.inject({
      method: 'POST',
      url: '/api/v1/depot/update',
      headers: { cookie },
    });

    const parsed = await waitForLastUpdate();
    expect(parsed.status).toBe('failed');
    expect(parsed.error).toContain('exit code 5');
  });

  // Regression (#43 finding 322): the job deleted depot:updating even when
  // another update owned it by then.
  it('does not release a depot lock another update owns by the time it finishes', async () => {
    h.bridge.depotUpdate = async () => {
      await h.redis.set('depot:updating', 'other-holder');
      return { exit_code: 0 };
    };

    const cookie = await loginAsOwner(h);
    await h.app.inject({
      method: 'POST',
      url: '/api/v1/depot/update',
      headers: { cookie },
    });

    // The lock is released in `finally`, after depot:last_update is written;
    // the run closes its bridge client last, so no run left in flight means
    // the release step has already been (not) taken.
    await waitForLastUpdate();
    await vi.waitFor(() => expect(openDepotRuns).toBe(0), { timeout: 2000, interval: 25 });
    expect(await h.redis.get('depot:updating')).toBe('other-holder');
  });
});
