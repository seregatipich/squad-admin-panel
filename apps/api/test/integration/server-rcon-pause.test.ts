import { auditLog, players, roleSquadPermissions, roles } from '@squad/db/schema';
import { RCON_PAUSE_CHANNEL, RCON_PAUSE_MAX_MINUTES, rconPauseKey } from '@squad/shared-types';
import { and, eq, gt } from 'drizzle-orm';
import Redis from 'ioredis';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { invalidatePermissionCache } from '../../src/lib/rbac.js';
import { sendRconCommandViaWorker } from '../../src/lib/rcon-worker-command.js';
import { auditLogMark, waitForAuditRows } from '../helpers/audit-since.js';
import { startFakeRconWorker } from '../helpers/fake-rcon-worker.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from './harness.js';

const OWNER_STEAM_ID = testSteamId(188100);

const createBody = {
  display_name: 'Rcon Pause Test Server',
  slug: 'rcon-pause-test-server',
  description: 'integration fixture',
  game_port: 7788,
  query_port: 27166,
  beacon_port: 15001,
  rcon_port: 21115,
  max_players: 80,
  tickrate: 50,
  multihome: '0.0.0.0',
  extra_args: '',
};

let h: IntegrationHarness;
let ownerRoleId: string;
let SERVER_ID: string;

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
  if (!ownerRole) throw new Error('Owner role missing — migration 0009 not applied?');
  ownerRoleId = ownerRole.id;

  const cookie = await loginAsOwner(h);
  const create = await h.app.inject({
    method: 'POST',
    url: '/api/v1/servers',
    headers: { cookie },
    payload: createBody,
  });
  expect(create.statusCode).toBe(201);
  SERVER_ID = create.json<{ id: string }>().id;
});

afterAll(async () => {
  await h.cleanup();
});

afterEach(async () => {
  await h.redis.del(rconPauseKey(SERVER_ID), `rcon:status:${SERVER_ID}`);
  await h.db
    .update(players)
    .set({ roleId: ownerRoleId })
    .where(eq(players.steamId64, OWNER_STEAM_ID));
  if (h.seed.ownerPlayerId) invalidatePermissionCache(h.seed.ownerPlayerId);
});

/** Repurposes the seeded owner's role to a fresh role granting exactly `keys` squad permissions; returns a session cookie for it. */
async function asRoleWithSquadPermissions(keys: string[]): Promise<string> {
  const roleId = uuidv7();
  await h.db.transaction(async (tx) => {
    await tx.insert(roles).values({
      id: roleId,
      name: `RconPause-${keys.join('-') || 'none'}-${roleId}`,
      color: 'blue',
      isSystemRole: false,
      panelAccess: true,
    });
    for (const key of keys) {
      await tx.insert(roleSquadPermissions).values({ roleId, squadPermissionKey: key });
    }
  });
  await h.db.update(players).set({ roleId }).where(eq(players.steamId64, h.seed.ownerSteamId64!));
  invalidatePermissionCache(h.seed.ownerPlayerId!);
  return loginAsOwner(h);
}

describeIfDb('PUT /api/v1/servers/:id/rcon-pause', () => {
  it('rejects an unauthenticated request', async () => {
    const resp = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${SERVER_ID}/rcon-pause`,
      payload: { minutes: 15 },
    });
    expect(resp.statusCode).toBe(401);
  });

  it('403s without the manageserver squad permission and stores nothing', async () => {
    const cookie = await asRoleWithSquadPermissions([]);
    const resp = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${SERVER_ID}/rcon-pause`,
      headers: { cookie },
      payload: { minutes: 15 },
    });
    expect(resp.statusCode).toBe(403);
    expect(resp.json()).toEqual({ error: 'forbidden', required: ['server:rcon_pause'] });
    expect(await h.redis.exists(rconPauseKey(SERVER_ID))).toBe(0);
  });

  it('stores the pause with its deadline as the key TTL, and audits who set it', async () => {
    const cookie = await asRoleWithSquadPermissions(['manageserver']);
    const mark = await auditLogMark(h.db);
    const before = Date.now();

    const resp = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${SERVER_ID}/rcon-pause`,
      headers: { cookie },
      payload: { minutes: 15, reason: 'maintenance' },
    });

    expect(resp.statusCode).toBe(200);
    const body = resp.json<{ until: string; by_name: string; reason: string }>();
    expect(body.reason).toBe('maintenance');
    expect(new Date(body.until).getTime()).toBeGreaterThanOrEqual(before + 15 * 60_000);
    const stored = JSON.parse((await h.redis.get(rconPauseKey(SERVER_ID))) as string) as {
      until: number;
      by_player_id: string;
    };
    expect(stored.by_player_id).toBe(h.seed.ownerPlayerId);
    const ttl = await h.redis.ttl(rconPauseKey(SERVER_ID));
    expect(ttl).toBeGreaterThan(15 * 60 - 5);
    expect(ttl).toBeLessThanOrEqual(15 * 60);

    const [audit] = await waitForAuditRows(
      h.db,
      and(
        eq(auditLog.actionType, 'server.rcon_pause'),
        eq(auditLog.targetId, SERVER_ID),
        eq(auditLog.statusCode, 200),
        gt(auditLog.id, mark),
      ),
    );
    expect(audit?.beforeSnapshot).toBeNull();
    expect(audit?.afterSnapshot).toMatchObject({ reason: 'maintenance', until: body.until });
  });

  it('defaults to 30 minutes and replaces the deadline of a pause already in force', async () => {
    const cookie = await loginAsOwner(h);
    const mark = await auditLogMark(h.db);
    await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${SERVER_ID}/rcon-pause`,
      headers: { cookie },
      payload: { minutes: 240 },
    });

    const resp = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${SERVER_ID}/rcon-pause`,
      headers: { cookie },
      payload: {},
    });

    expect(resp.statusCode).toBe(200);
    const ttl = await h.redis.ttl(rconPauseKey(SERVER_ID));
    expect(ttl).toBeLessThanOrEqual(30 * 60);
    expect(ttl).toBeGreaterThan(30 * 60 - 5);
    const rows = await waitForAuditRows(
      h.db,
      and(
        eq(auditLog.actionType, 'server.rcon_pause'),
        eq(auditLog.targetId, SERVER_ID),
        gt(auditLog.id, mark),
      ),
      2,
    );
    expect(rows.at(-1)?.beforeSnapshot).toMatchObject({ by_player_id: h.seed.ownerPlayerId });
  });

  it('refuses a pause beyond the cap or below one minute and stores nothing', async () => {
    const cookie = await loginAsOwner(h);
    for (const minutes of [RCON_PAUSE_MAX_MINUTES + 1, 0, -5, 1.5]) {
      const resp = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/servers/${SERVER_ID}/rcon-pause`,
        headers: { cookie },
        payload: { minutes },
      });
      expect(resp.statusCode, `minutes=${minutes}`).toBe(400);
    }
    expect(await h.redis.exists(rconPauseKey(SERVER_ID))).toBe(0);
  });

  it('answers 404 for a server that does not exist', async () => {
    const cookie = await loginAsOwner(h);
    const resp = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${uuidv7()}/rcon-pause`,
      headers: { cookie },
      payload: { minutes: 5 },
    });
    expect(resp.statusCode).toBe(404);
  });

  it('announces the change on the pause channel so the worker applies it within a second', async () => {
    const cookie = await loginAsOwner(h);
    const subscriber = new Redis(process.env.TEST_REDIS_URL as string);
    const messages: string[] = [];
    subscriber.on('message', (channel, message) => {
      if (channel === RCON_PAUSE_CHANNEL) messages.push(message);
    });
    await subscriber.subscribe(RCON_PAUSE_CHANNEL);
    try {
      await h.app.inject({
        method: 'PUT',
        url: `/api/v1/servers/${SERVER_ID}/rcon-pause`,
        headers: { cookie },
        payload: { minutes: 5 },
      });
      await h.app.inject({
        method: 'DELETE',
        url: `/api/v1/servers/${SERVER_ID}/rcon-pause`,
        headers: { cookie },
      });
      await expect.poll(() => messages).toEqual([SERVER_ID, SERVER_ID]);
    } finally {
      await subscriber.quit();
    }
  });
});

describeIfDb('DELETE /api/v1/servers/:id/rcon-pause', () => {
  it('403s without the manageserver squad permission and keeps the pause', async () => {
    const owner = await loginAsOwner(h);
    await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${SERVER_ID}/rcon-pause`,
      headers: { cookie: owner },
      payload: { minutes: 5 },
    });
    const cookie = await asRoleWithSquadPermissions([]);

    const resp = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/servers/${SERVER_ID}/rcon-pause`,
      headers: { cookie },
    });

    expect(resp.statusCode).toBe(403);
    expect(await h.redis.exists(rconPauseKey(SERVER_ID))).toBe(1);
  });

  it('lifts the pause and audits it with the pause it ended', async () => {
    const cookie = await loginAsOwner(h);
    await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${SERVER_ID}/rcon-pause`,
      headers: { cookie },
      payload: { minutes: 5, reason: 'tool' },
    });
    const mark = await auditLogMark(h.db);

    const resp = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/servers/${SERVER_ID}/rcon-pause`,
      headers: { cookie },
    });

    expect(resp.statusCode).toBe(200);
    expect(resp.json()).toEqual({ lifted: true });
    expect(await h.redis.exists(rconPauseKey(SERVER_ID))).toBe(0);
    const [audit] = await waitForAuditRows(
      h.db,
      and(
        eq(auditLog.actionType, 'server.rcon_resume'),
        eq(auditLog.targetId, SERVER_ID),
        gt(auditLog.id, mark),
      ),
    );
    expect(audit?.beforeSnapshot).toMatchObject({ reason: 'tool' });
  });

  it('is idempotent when no pause is in force', async () => {
    const cookie = await loginAsOwner(h);
    const resp = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/servers/${SERVER_ID}/rcon-pause`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    expect(resp.json()).toEqual({ lifted: false });
  });
});

describeIfDb('operator commands while the panel is paused', () => {
  it('refuses the command with rcon_paused and the deadline, and enqueues nothing', async () => {
    const until = new Date(Date.now() + 600_000).toISOString();
    const worker = await startFakeRconWorker(h.redis, SERVER_ID, () => ({
      kind: 'ok',
      response: 'ok',
    }));
    await h.redis.set(
      `rcon:status:${SERVER_ID}`,
      JSON.stringify({ state: 'paused', until, by_name: 'Operator' }),
    );

    try {
      const outcome = await sendRconCommandViaWorker(h.redis, {
        serverId: SERVER_ID,
        command: 'AdminBroadcast',
        args: ['hello'],
      });

      expect(outcome).toEqual({ attempted: false, reason: 'rcon_paused', detail: until });
      expect(worker.requests).toHaveLength(0);
    } finally {
      await worker.stop();
    }
  });

  it('still reports a server with no status as not connected', async () => {
    const outcome = await sendRconCommandViaWorker(h.redis, {
      serverId: SERVER_ID,
      command: 'AdminBroadcast',
      args: ['hello'],
    });
    expect(outcome).toMatchObject({ attempted: false, reason: 'worker_not_connected' });
  });
});
