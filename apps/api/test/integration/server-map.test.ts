import { layers, matches, players, roleSquadPermissions, roles, servers } from '@squad/db/schema';
import { and, eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { invalidatePermissionCache } from '../../src/lib/rbac.js';
import type { WorkerRconCommandOutcome } from '../../src/lib/rcon-worker-command.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import {
  assertAuditRow,
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
} from './harness.js';

vi.mock('../../src/lib/rcon-worker-command.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/rcon-worker-command.js')>()),
  sendRconCommandViaWorker: vi.fn(),
}));

import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { sendRconCommandViaWorker } from '../../src/lib/rcon-worker-command.js';

const OWNER_STEAM_ID = testSteamId(187000);
const RUN_TAG = Date.now().toString(36);
const LAYER_ACTIVE = `RM3TestLayer_Active_${RUN_TAG}`;
const LAYER_NEXT = `RM3TestLayer_Next_${RUN_TAG}`;
const LAYER_DEPRECATED = `RM3TestLayer_Deprecated_${RUN_TAG}`;
const LAYER_UNKNOWN = `RM3TestLayer_Unknown_${RUN_TAG}`;

let h: IntegrationHarness;
let ownerRoleId: string;
let serverId: string;
const createdRoleIds: string[] = [];

function okOutcome(overrides: Partial<WorkerRconCommandOutcome> = {}): WorkerRconCommandOutcome {
  return {
    attempted: true,
    ok: true,
    requestId: 'req-test',
    response: 'ok',
    reply: { verdict: 'unknown' },
    via: 'worker-rcon',
    ...overrides,
  } as WorkerRconCommandOutcome;
}

function notConnectedOutcome(): WorkerRconCommandOutcome {
  return { attempted: false, reason: 'worker_not_connected' };
}

function rconStatus(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    state: 'connected',
    ts: '2026-07-14T10:00:00.000Z',
    player_count: 42,
    current_map: LAYER_ACTIVE,
    game_mode: 'RAAS',
    next_layer: LAYER_NEXT,
    ...overrides,
  });
}

// One app + database per file; the read-only layer catalog is seeded once.
// Each test gets its own server, so the Redis status, open matches and audit
// rows (all keyed by server id) never leak between tests — including into the
// negative "no audit row" assertion.
beforeAll(async () => {
  h = await buildIntegrationApp({ seedOwner: { steamId64: OWNER_STEAM_ID }, seedOwnerGuard: true });
  const [ownerRole] = await h.db
    .select({ id: roles.id })
    .from(roles)
    .where(and(eq(roles.name, 'Owner'), eq(roles.isSystemRole, true)))
    .limit(1);
  if (!ownerRole) throw new Error('Owner role missing');
  ownerRoleId = ownerRole.id;
  await h.db.insert(layers).values([
    {
      id: uuidv7(),
      name: `RM3 Test Active ${RUN_TAG}`,
      layerId: LAYER_ACTIVE,
      map: 'RM3 Test Map',
      gamemode: 'RAAS',
      version: 'v1',
      isSeed: false,
      teams: {},
    },
    {
      id: uuidv7(),
      name: `RM3 Test Next ${RUN_TAG}`,
      layerId: LAYER_NEXT,
      map: 'RM3 Test Map 2',
      gamemode: 'AAS',
      version: 'v1',
      isSeed: false,
      teams: {},
    },
    {
      id: uuidv7(),
      name: `RM3 Test Deprecated ${RUN_TAG}`,
      layerId: LAYER_DEPRECATED,
      map: 'RM3 Test Map 3',
      gamemode: 'Invasion',
      version: 'v1',
      isSeed: false,
      teams: {},
      deprecated: true,
    },
  ]);
});

afterAll(async () => {
  await h?.cleanup();
});

beforeEach(async () => {
  await h.db
    .update(players)
    .set({ roleId: ownerRoleId })
    .where(eq(players.steamId64, OWNER_STEAM_ID));
  for (const id of createdRoleIds.splice(0)) {
    await h.db.delete(roles).where(eq(roles.id, id));
  }
  invalidatePermissionCache(h.seed.ownerPlayerId!);
  serverId = uuidv7();
  await h.db.insert(servers).values({
    id: serverId,
    displayName: 'Map Widget Test Server',
    slug: `map-widget-test-${serverId}`,
  });
  vi.mocked(sendRconCommandViaWorker).mockReset();
});

async function asRoleWithSquadPermissions(keys: string[]): Promise<string> {
  const roleId = uuidv7();
  createdRoleIds.push(roleId);
  await h.db.transaction(async (tx) => {
    await tx.insert(roles).values({
      id: roleId,
      name: `MapWidget-${keys.join('-') || 'none'}-${roleId}`,
      color: 'blue',
      isSystemRole: false,
      panelAccess: true,
    });
    for (const key of keys) {
      await tx.insert(roleSquadPermissions).values({ roleId, squadPermissionKey: key });
    }
  });
  const steamId = h.seed.ownerSteamId64!;
  await h.db.update(players).set({ roleId }).where(eq(players.steamId64, steamId));
  invalidatePermissionCache(h.seed.ownerPlayerId!);
  return loginAsOwner(h);
}

describeIfDb('GET /api/v1/servers/:serverId/map', () => {
  it('rejects an unauthenticated request', async () => {
    const resp = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${serverId}/map`,
    });
    expect(resp.statusCode).toBe(401);
  });

  it('returns current/next resolved against the layer catalog, and match_started_at from the open match', async () => {
    await h.redis.set(`rcon:status:${serverId}`, rconStatus());
    await h.db.insert(matches).values({
      serverId,
      layer: LAYER_ACTIVE,
      map: 'RM3 Test Map',
      gameMode: 'RAAS',
      startedAt: new Date('2026-07-14T09:45:00.000Z'),
    });

    const cookie = await asRoleWithSquadPermissions([]);
    const resp = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${serverId}/map`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    const body = resp.json();
    expect(body.current).toMatchObject({
      layer: LAYER_ACTIVE,
      map: 'RM3 Test Map',
      gamemode: 'RAAS',
      deprecated: false,
    });
    expect(body.next).toMatchObject({
      layer: LAYER_NEXT,
      map: 'RM3 Test Map 2',
      gamemode: 'AAS',
      deprecated: false,
    });
    expect(body.match_started_at).toBe('2026-07-14T09:45:00.000Z');
  });

  it('resolves the ids the game reports against the seeded Squad 10.6 catalog', async () => {
    await h.redis.set(
      `rcon:status:${serverId}`,
      rconStatus({ current_map: 'Anvil_RAAS_v1', next_layer: 'Chora_TC_v1', game_mode: undefined }),
    );
    const cookie = await asRoleWithSquadPermissions([]);
    const resp = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${serverId}/map`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    const body = resp.json();
    expect(body.current).toMatchObject({ layer: 'Anvil_RAAS_v1', map: 'Anvil', gamemode: 'RAAS' });
    expect(body.next).toMatchObject({
      layer: 'Chora_TC_v1',
      map: 'Chora',
      gamemode: 'TerritoryControl',
    });
  });

  it('sends the layer id from the seeded catalog to AdminChangeLayer and rejects its display name', async () => {
    vi.mocked(sendRconCommandViaWorker).mockResolvedValue(okOutcome());
    const cookie = await asRoleWithSquadPermissions(['changemap']);
    const url = `/api/v1/servers/${serverId}/map/change`;

    const byId = await h.app.inject({
      method: 'POST',
      url,
      headers: { cookie },
      payload: { layer: 'Anvil_RAAS_v1' },
    });
    expect(byId.statusCode).toBe(200);
    expect(sendRconCommandViaWorker).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ command: 'AdminChangeLayer', args: ['Anvil_RAAS_v1'] }),
    );

    vi.mocked(sendRconCommandViaWorker).mockClear();
    const byDisplayName = await h.app.inject({
      method: 'POST',
      url,
      headers: { cookie },
      payload: { layer: 'Anvil RAAS v1' },
    });
    expect(byDisplayName.statusCode).toBe(404);
    expect(byDisplayName.json()).toMatchObject({ error: 'unknown_layer' });
    expect(sendRconCommandViaWorker).not.toHaveBeenCalled();
  });

  it('returns next: null when ShowNextMap reports no next layer set ("to be voted")', async () => {
    await h.redis.set(`rcon:status:${serverId}`, rconStatus({ next_layer: undefined }));
    const cookie = await asRoleWithSquadPermissions([]);
    const resp = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${serverId}/map`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    expect(resp.json().next).toBeNull();
    expect(resp.json().match_started_at).toBeNull();
  });
});

describeIfDb('POST /api/v1/servers/:serverId/map/next', () => {
  it('rejects an unauthenticated request', async () => {
    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/map/next`,
      payload: { layer: LAYER_NEXT },
    });
    expect(resp.statusCode).toBe(401);
  });

  it('403s without the changemap squad permission and does not enqueue an RCON command', async () => {
    const cookie = await asRoleWithSquadPermissions([]);
    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/map/next`,
      headers: { cookie },
      payload: { layer: LAYER_NEXT },
    });
    expect(resp.statusCode).toBe(403);
    expect(resp.json()).toMatchObject({
      error: 'forbidden',
      required: ['server:change_map'],
    });
    expect(sendRconCommandViaWorker).not.toHaveBeenCalled();
  });

  it('404s for a layer not present in the catalog', async () => {
    const cookie = await asRoleWithSquadPermissions(['changemap']);
    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/map/next`,
      headers: { cookie },
      payload: { layer: LAYER_UNKNOWN },
    });
    expect(resp.statusCode).toBe(404);
    expect(resp.json()).toMatchObject({ error: 'unknown_layer' });
    expect(sendRconCommandViaWorker).not.toHaveBeenCalled();
  });

  it('409s for a deprecated layer without confirm_deprecated', async () => {
    const cookie = await asRoleWithSquadPermissions(['changemap']);
    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/map/next`,
      headers: { cookie },
      payload: { layer: LAYER_DEPRECATED },
    });
    expect(resp.statusCode).toBe(409);
    expect(resp.json()).toMatchObject({ error: 'deprecated_layer_confirmation_required' });
    expect(sendRconCommandViaWorker).not.toHaveBeenCalled();
  });

  it('enqueues AdminSetNextLayer, writes an audit entry, patches redis, and publishes server.map.changed on success', async () => {
    vi.mocked(sendRconCommandViaWorker).mockResolvedValueOnce(okOutcome());
    await h.redis.set(`rcon:status:${serverId}`, rconStatus());
    const cookie = await asRoleWithSquadPermissions(['changemap']);

    const received: unknown[] = [];
    const unsub = h.app.liveBus.subscribe((event) => received.push(event));

    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/map/next`,
      headers: { cookie },
      payload: { layer: LAYER_NEXT },
    });
    unsub();

    expect(resp.statusCode).toBe(200);
    expect(sendRconCommandViaWorker).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        serverId,
        command: 'AdminSetNextLayer',
        args: [LAYER_NEXT],
      }),
    );

    const audit = await assertAuditRow(h, {
      action: 'server.map.set_next',
      resource: 'server',
      targetId: serverId,
    });
    expect(audit.afterSnapshot).toMatchObject({ layer: LAYER_NEXT });

    const patched = JSON.parse((await h.redis.get(`rcon:status:${serverId}`)) ?? '{}');
    expect(patched.next_layer).toBe(LAYER_NEXT);

    expect(received).toContainEqual(
      expect.objectContaining({
        type: 'server.map.changed',
        data: expect.objectContaining({
          server_id: serverId,
          action: 'server.map.set_next',
          layer: LAYER_NEXT,
        }),
      }),
    );
  });

  // patchNextLayer must preserve the key's remaining TTL, not reset it with a fresh `EX 300`,
  // which would extend a stale 'connected' status left by a dead worker.
  it('patches next_layer with KEEPTTL instead of resetting the key TTL', async () => {
    vi.mocked(sendRconCommandViaWorker).mockResolvedValueOnce(okOutcome());
    const key = `rcon:status:${serverId}`;
    await h.redis.set(key, rconStatus(), 'EX', 30);
    const cookie = await asRoleWithSquadPermissions(['changemap']);

    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/map/next`,
      headers: { cookie },
      payload: { layer: LAYER_NEXT },
    });
    expect(resp.statusCode).toBe(200);

    const ttl = await h.redis.ttl(key);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(30);
    const patched = JSON.parse((await h.redis.get(key)) ?? '{}');
    expect(patched.next_layer).toBe(LAYER_NEXT);
  });

  it('accepts a deprecated layer with confirm_deprecated: true', async () => {
    vi.mocked(sendRconCommandViaWorker).mockResolvedValueOnce(okOutcome());
    await h.redis.set(`rcon:status:${serverId}`, rconStatus());
    const cookie = await asRoleWithSquadPermissions(['changemap']);

    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/map/next`,
      headers: { cookie },
      payload: { layer: LAYER_DEPRECATED, confirm_deprecated: true },
    });
    expect(resp.statusCode).toBe(200);
    expect(sendRconCommandViaWorker).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ command: 'AdminSetNextLayer', args: [LAYER_DEPRECATED] }),
    );
  });

  it('502s and audits the rejected attempt, without a layer snapshot, when the worker is not connected', async () => {
    vi.mocked(sendRconCommandViaWorker).mockResolvedValueOnce(notConnectedOutcome());
    await h.redis.set(`rcon:status:${serverId}`, rconStatus());
    const cookie = await asRoleWithSquadPermissions(['changemap']);

    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/map/next`,
      headers: { cookie },
      payload: { layer: LAYER_NEXT },
    });
    expect(resp.statusCode).toBe(502);
    expect(resp.json()).toMatchObject({ error: 'rcon_unavailable' });

    const audit = await assertAuditRow(h, {
      action: 'server.map.set_next',
      resource: 'server',
      targetId: serverId,
      statusCode: 502,
    });
    expect(audit.afterSnapshot).toBeNull();
  });
});

describeIfDb('POST /api/v1/servers/:serverId/map/change', () => {
  it('403s without the changemap squad permission', async () => {
    const cookie = await asRoleWithSquadPermissions([]);
    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/map/change`,
      headers: { cookie },
      payload: { layer: LAYER_NEXT },
    });
    expect(resp.statusCode).toBe(403);
    expect(sendRconCommandViaWorker).not.toHaveBeenCalled();
  });

  it('enqueues AdminChangeLayer and writes a server.map.change audit entry on success', async () => {
    vi.mocked(sendRconCommandViaWorker).mockResolvedValueOnce(okOutcome());
    const cookie = await asRoleWithSquadPermissions(['changemap']);

    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/map/change`,
      headers: { cookie },
      payload: { layer: LAYER_NEXT },
    });
    expect(resp.statusCode).toBe(200);
    expect(sendRconCommandViaWorker).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        serverId,
        command: 'AdminChangeLayer',
        args: [LAYER_NEXT],
      }),
    );

    const audit = await assertAuditRow(h, {
      action: 'server.map.change',
      resource: 'server',
      targetId: serverId,
    });
    expect(audit.afterSnapshot).toMatchObject({ layer: LAYER_NEXT });
  });
});

describeIfDb('POST /api/v1/servers/:serverId/map/end-match', () => {
  it('403s without the changemap squad permission', async () => {
    const cookie = await asRoleWithSquadPermissions([]);
    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/map/end-match`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(403);
    expect(sendRconCommandViaWorker).not.toHaveBeenCalled();
  });

  it('enqueues AdminEndMatch and writes a server.map.end_match audit entry with the current layer', async () => {
    vi.mocked(sendRconCommandViaWorker).mockResolvedValueOnce(okOutcome());
    await h.redis.set(`rcon:status:${serverId}`, rconStatus());
    const cookie = await asRoleWithSquadPermissions(['changemap']);

    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/map/end-match`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    expect(sendRconCommandViaWorker).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ serverId, command: 'AdminEndMatch', args: [] }),
    );

    const audit = await assertAuditRow(h, {
      action: 'server.map.end_match',
      resource: 'server',
      targetId: serverId,
    });
    expect(audit.afterSnapshot).toMatchObject({ layer: LAYER_ACTIVE });
  });
});
