import {
  moderationActions,
  players,
  remoteListTokens,
  roleSquadPermissions,
  roles,
  serverCredentials,
  servers,
} from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { invalidateAllPermissionCaches, invalidatePermissionCache } from '../../src/lib/rbac.js';
import { createSession } from '../../src/lib/sessions.js';
import { parseTrustProxy } from '../../src/lib/trust-proxy.js';
import { REMOTE_LIST_RATE_LIMIT_PREFIX } from '../../src/routes/remote-lists.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from './harness.js';

vi.mock('../../src/lib/rcon-worker-command.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/rcon-worker-command.js')>()),
  sendRconCommandViaWorker: vi.fn(),
}));

vi.mock('node:dns/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:dns/promises')>();
  return {
    ...actual,
    lookup: vi.fn((host: string, options?: unknown) =>
      host === 'silent-resolver.test'
        ? new Promise(() => undefined)
        : (actual.lookup as (host: string, options?: unknown) => Promise<unknown>)(host, options),
    ),
  };
});

import type { WorkerRconCommandOutcome } from '../../src/lib/rcon-worker-command.js';
import { sendRconCommandViaWorker } from '../../src/lib/rcon-worker-command.js';

/**
 * Findings of the independent review of #196 phases 1-4, through the real routes and Postgres:
 * the "server is pulling" evidence a URL holder could fake, the permissions of the switches and
 * tokens, the forced Admins.cfg sync of a server that pulls the admin list, and a list ban of a
 * player who is not on the server. Only worker-rcon is replaced.
 */

const OWNER_STEAM = testSteamId(962001);
const ACTOR_STEAM = testSteamId(962002);
const SERVER_HOST = '192.0.2.10';
const OUTSIDER = '203.0.113.9';
const CADDY_PEER = '172.18.0.5';

let h: IntegrationHarness;
let ownerCookie: string;
let actorId: string;
let actorCookie: string;
let seedCounter = 962100;

beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: OWNER_STEAM, canonicalName: 'ReviewFindingsOwner' },
    bridge: makeFakeBridge(),
    trustProxy: parseTrustProxy(undefined),
  });
  ownerCookie = await loginAsOwner(h);

  const roleId = uuidv7();
  await h.db
    .insert(roles)
    .values({ id: roleId, name: 'ReviewFindingsModerator', panelAccess: true });
  await h.db.insert(roleSquadPermissions).values([
    { roleId, squadPermissionKey: 'kick' },
    { roleId, squadPermissionKey: 'ban' },
  ]);
  const [actor] = await h.db
    .insert(players)
    .values({
      steamId64: ACTOR_STEAM,
      eosId: '0002e10186d9414e8e15c66eb3dbf7e6',
      canonicalName: 'ReviewFindingsModerator',
      canonicalNameNormalized: 'reviewfindingsmoderator',
      roleId,
    })
    .returning({ id: players.id });
  if (!actor) throw new Error('actor seed failed');
  actorId = actor.id;
  invalidatePermissionCache(actorId);
  const { token } = await createSession(h.db, h.redis, {
    playerId: actorId,
    ip: null,
    userAgent: 'review-findings',
    ttlMs: 21_600_000,
  });
  actorCookie = `__Host-sid=${token}`;
}, 60_000);

beforeEach(async () => {
  vi.mocked(sendRconCommandViaWorker).mockReset();
  vi.mocked(sendRconCommandViaWorker).mockResolvedValue(okOutcome());
  for (const key of await h.redis.keys(`${REMOTE_LIST_RATE_LIMIT_PREFIX}*`)) await h.redis.del(key);
});

afterEach(() => {
  invalidateAllPermissionCaches();
});

afterAll(async () => {
  invalidateAllPermissionCaches();
  await h.cleanup();
}, 60_000);

function okOutcome(): WorkerRconCommandOutcome {
  return {
    attempted: true,
    ok: true,
    requestId: 'req-review',
    response: 'ok',
    reply: { verdict: 'unknown' },
    outcome: 'unconfirmed',
    via: 'worker-rcon',
  } as WorkerRconCommandOutcome;
}

function playerNotFoundOutcome(
  detail = 'ERROR: Unable to find player with name or id (offline)',
): WorkerRconCommandOutcome {
  return {
    attempted: true,
    ok: false,
    requestId: 'req-review',
    reason: 'game_rejected',
    code: 'player_not_found',
    detail,
    via: 'worker-rcon',
  };
}

async function seedServer(
  displayName: string,
  opts: {
    runtime?: 'container' | 'external';
    rconHost?: string | null;
    adminsVia?: boolean;
    bansVia?: boolean;
  } = {},
): Promise<string> {
  const id = uuidv7();
  await h.db.insert(servers).values({
    id,
    displayName,
    slug: `review-${id}`,
    runtime: opts.runtime ?? 'container',
    adminsViaRemoteList: opts.adminsVia ?? false,
    bansViaRemoteList: opts.bansVia ?? false,
  });
  if (opts.rconHost !== undefined) {
    await h.db.insert(serverCredentials).values({
      serverId: id,
      rconHost: opts.rconHost,
      rconPort: 21114,
      rconPasswordEncrypted: Buffer.from('x'),
    });
  }
  return id;
}

async function seedPlayer() {
  const suffix = seedCounter++;
  const name = `ReviewPlayer${suffix}`;
  const eosId = `0002${String(suffix).padStart(28, '0')}`;
  const [row] = await h.db
    .insert(players)
    .values({
      steamId64: testSteamId(suffix),
      eosId,
      canonicalName: name,
      canonicalNameNormalized: name.toLowerCase(),
    })
    .returning({ id: players.id });
  if (!row) throw new Error('player seed failed');
  return { id: row.id, eosId };
}

async function createToken(
  kind: 'admins' | 'bans',
  serverId?: string,
  cookie = ownerCookie,
): Promise<{ id: string; token: string }> {
  const res = await h.app.inject({
    method: 'POST',
    url: '/api/v1/remote-lists/tokens',
    headers: { cookie },
    payload: { kind, label: 'review', ...(serverId ? { server_id: serverId } : {}) },
  });
  expect(res.statusCode).toBe(201);
  return res.json() as { id: string; token: string };
}

/** A fetch as Caddy forwards it: the peer is the proxy, the client is in X-Forwarded-For. */
function fetchList(file: 'admins.cfg' | 'bans.cfg', token: string, clientIp = '127.0.0.1') {
  return h.app.inject({
    method: 'GET',
    url: `/api/v1/public/remote-lists/${file}?token=${encodeURIComponent(token)}`,
    remoteAddress: CADDY_PEER,
    headers: { 'x-forwarded-for': clientIp },
  });
}

async function listState(serverId: string) {
  const res = await h.app.inject({
    method: 'GET',
    url: `/api/v1/servers/${serverId}/remote-lists`,
    headers: { cookie: ownerCookie },
  });
  expect(res.statusCode).toBe(200);
  return res.json() as {
    admins: { pulling: boolean; last_fetched_at: string | null };
    bans: { pulling: boolean; last_fetched_at: string | null };
  };
}

function postBan(playerId: string, serverId: string) {
  return h.app.inject({
    method: 'POST',
    url: `/api/v1/players/${playerId}/moderation-actions`,
    headers: { cookie: actorCookie, 'content-type': 'application/json' },
    payload: JSON.stringify({
      server_id: serverId,
      action_type: 'ban',
      reason: 'cheating',
      ban_length: '7d',
    }),
  });
}

async function seedPrivilegedCookie(opts: {
  canAssignRoles: boolean;
  squadPermissions: string[];
}): Promise<string> {
  const roleId = uuidv7();
  await h.db.insert(roles).values({
    id: roleId,
    name: `Review-Role-${roleId}`,
    color: 'neutral',
    isSystemRole: false,
    panelAccess: true,
    canManageInfrastructure: true,
    canAssignRoles: opts.canAssignRoles,
  });
  for (const key of opts.squadPermissions) {
    await h.db.insert(roleSquadPermissions).values({ roleId, squadPermissionKey: key });
  }
  const playerId = uuidv7();
  const name = `Review-${playerId.slice(0, 8)}`;
  await h.db.insert(players).values({
    id: playerId,
    steamId64: testSteamId(seedCounter++),
    canonicalName: name,
    canonicalNameNormalized: name.toLowerCase(),
    roleId,
  });
  invalidatePermissionCache(playerId);
  const { token } = await createSession(h.db, h.redis, {
    playerId,
    ip: null,
    userAgent: 'review-findings-privileged',
    ttlMs: 21_600_000,
  });
  return `__Host-sid=${token}`;
}

describe('"server is pulling" cannot be faked by a holder of the URL', () => {
  it('serves the list to an outsider but does not count it as a pull, so a panel ban keeps AdminBan', async () => {
    const serverId = await seedServer('Faked Pull', { runtime: 'external', rconHost: SERVER_HOST });
    await h.db.update(servers).set({ bansViaRemoteList: true }).where(eq(servers.id, serverId));
    const token = await createToken('bans', serverId);

    const anonymous = await fetchList('bans.cfg', token.token, OUTSIDER);
    expect(anonymous.statusCode).toBe(200);
    const state = await listState(serverId);
    expect(state.bans).toEqual({ token_count: 1, last_fetched_at: null, pulling: false });

    const target = await seedPlayer();
    const res = await postBan(target.id, serverId);
    expect(res.statusCode).toBe(200);
    expect(sendRconCommandViaWorker).toHaveBeenCalledWith(
      h.redis,
      expect.objectContaining({ command: 'AdminBan' }),
    );
    const [row] = await h.db
      .select({ context: moderationActions.context })
      .from(moderationActions)
      .where(eq(moderationActions.playerId, target.id));
    expect(row?.context).toMatchObject({ enforced_via: 'bans_cfg' });
  });

  it('counts a fetch from the external server’s configured address, behind the trusted proxy', async () => {
    const serverId = await seedServer('Real Pull', { runtime: 'external', rconHost: SERVER_HOST });
    const token = await createToken('bans', serverId);
    expect((await fetchList('bans.cfg', token.token, SERVER_HOST)).statusCode).toBe(200);
    expect((await listState(serverId)).bans.pulling).toBe(true);
  });

  it('compares the IPv4-mapped spelling and resolves a configured host name', async () => {
    const mapped = await seedServer('Mapped', { runtime: 'external', rconHost: SERVER_HOST });
    const mappedToken = await createToken('bans', mapped);
    await fetchList('bans.cfg', mappedToken.token, `::ffff:${SERVER_HOST}`);
    expect((await listState(mapped)).bans.pulling).toBe(true);

    const named = await seedServer('Named', { runtime: 'external', rconHost: 'localhost' });
    const namedToken = await createToken('bans', named);
    await fetchList('bans.cfg', namedToken.token, OUTSIDER);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await listState(named)).bans.pulling).toBe(false);
    await fetchList('bans.cfg', namedToken.token, '127.0.0.1');
    await vi.waitFor(async () => expect((await listState(named)).bans.pulling).toBe(true));
  });

  it('does not hold the list back for a host name that never resolves', async () => {
    const serverId = await seedServer('Silent Resolver', {
      runtime: 'external',
      rconHost: 'silent-resolver.test',
    });
    const token = await createToken('bans', serverId);

    const startedAt = performance.now();
    const res = await fetchList('bans.cfg', token.token, SERVER_HOST);
    const elapsedMs = performance.now() - startedAt;

    expect(res.statusCode).toBe(200);
    expect(elapsedMs).toBeLessThan(1_000);
    expect((await listState(serverId)).bans.pulling).toBe(false);
  });

  it('answers the list and keeps the process alive when recording a named-host pull fails', async () => {
    const serverId = await seedServer('Failing Record', {
      runtime: 'external',
      rconHost: 'localhost',
    });
    const token = await createToken('bans', serverId);
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    const update = vi.spyOn(h.app.db, 'update').mockImplementationOnce(() => {
      throw new Error('database unavailable');
    });
    try {
      const res = await fetchList('bans.cfg', token.token, '127.0.0.1');
      await vi.waitFor(() => expect(update).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(res.statusCode).toBe(200);
      expect(unhandled).not.toHaveBeenCalled();
      expect((await listState(serverId)).bans.pulling).toBe(false);
    } finally {
      process.off('unhandledRejection', unhandled);
      update.mockRestore();
    }
  });

  it('never counts a fetch of an external server with no configured host', async () => {
    const noHost = await seedServer('No Host', { runtime: 'external', rconHost: null });
    const noCredentials = await seedServer('No Credentials', { runtime: 'external' });
    for (const serverId of [noHost, noCredentials]) {
      const token = await createToken('admins', serverId);
      await fetchList('admins.cfg', token.token, SERVER_HOST);
      await fetchList('admins.cfg', token.token, '127.0.0.1');
      expect((await listState(serverId)).admins.pulling).toBe(false);
    }
  });

  it('counts a local fetch for a container server and rejects a public one', async () => {
    const serverId = await seedServer('Container Pull');
    const token = await createToken('admins', serverId);
    await fetchList('admins.cfg', token.token, OUTSIDER);
    expect((await listState(serverId)).admins.pulling).toBe(false);
    await fetchList('admins.cfg', token.token, '172.18.0.5');
    expect((await listState(serverId)).admins.pulling).toBe(true);
  });

  it('still records every fetch of an unbound token', async () => {
    const token = await createToken('bans');
    await fetchList('bans.cfg', token.token, OUTSIDER);
    const [row] = await h.db
      .select({ lastFetchedAt: remoteListTokens.lastFetchedAt })
      .from(remoteListTokens)
      .where(eq(remoteListTokens.id, token.id));
    expect(row?.lastFetchedAt).toBeInstanceOf(Date);
  });

  it('does not count a fetch whose list failed to render, and counts the next one that is served', async () => {
    const serverId = await seedServer('Render Failure');
    const token = await createToken('admins', serverId);

    const failing = vi.spyOn(h.db, 'execute').mockRejectedValue(new Error('snapshot failed'));
    const failed = await fetchList('admins.cfg', token.token, '172.18.0.5');
    failing.mockRestore();
    expect(failed.statusCode).toBe(500);
    expect((await listState(serverId)).admins).toEqual({
      token_count: 1,
      last_fetched_at: null,
      pulling: false,
    });

    expect((await fetchList('admins.cfg', token.token, '172.18.0.5')).statusCode).toBe(200);
    expect((await listState(serverId)).admins.pulling).toBe(true);
  });
});

describe('switches and tokens need the permission that guards the list file', () => {
  it('refuses both switches to a role with config:edit but neither list permission', async () => {
    const cookie = await seedPrivilegedCookie({ canAssignRoles: false, squadPermissions: [] });
    const serverId = await seedServer('Switch Perms');
    for (const [body, required] of [
      [{ bans_via_remote_list: true }, 'mod:ban_perm'],
      [{ admins_via_remote_list: true }, 'user:manage_roles'],
    ] as const) {
      const res = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/servers/${serverId}/remote-lists`,
        headers: { cookie },
        payload: body,
      });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ error: 'forbidden', required_permission: required });
    }
    const [row] = await h.db
      .select({ a: servers.adminsViaRemoteList, b: servers.bansViaRemoteList })
      .from(servers)
      .where(eq(servers.id, serverId));
    expect(row).toEqual({ a: false, b: false });
  });

  it('lets each permission through for its own list only', async () => {
    const banCookie = await seedPrivilegedCookie({
      canAssignRoles: false,
      squadPermissions: ['ban'],
    });
    const rolesCookie = await seedPrivilegedCookie({ canAssignRoles: true, squadPermissions: [] });
    const serverId = await seedServer('Switch Split');
    const put = (cookie: string, body: object) =>
      h.app.inject({
        method: 'PUT',
        url: `/api/v1/servers/${serverId}/remote-lists`,
        headers: { cookie },
        payload: body,
      });
    expect((await put(banCookie, { bans_via_remote_list: true })).statusCode).toBe(200);
    expect((await put(banCookie, { admins_via_remote_list: true })).statusCode).toBe(403);
    expect((await put(rolesCookie, { admins_via_remote_list: true })).statusCode).toBe(200);
    expect((await put(rolesCookie, { bans_via_remote_list: false })).statusCode).toBe(403);
    expect(
      (await put(banCookie, { bans_via_remote_list: false, admins_via_remote_list: false }))
        .statusCode,
    ).toBe(403);
  });

  it('refuses token create and revoke without the permission of the token kind', async () => {
    const noPerms = await seedPrivilegedCookie({ canAssignRoles: false, squadPermissions: [] });
    for (const [kind, required] of [
      ['bans', 'mod:ban_perm'],
      ['admins', 'user:manage_roles'],
    ] as const) {
      const create = await h.app.inject({
        method: 'POST',
        url: '/api/v1/remote-lists/tokens',
        headers: { cookie: noPerms },
        payload: { kind, label: 'nope' },
      });
      expect(create.statusCode).toBe(403);
      expect(create.json()).toEqual({ error: 'forbidden', required_permission: required });

      const token = await createToken(kind);
      const revoke = await h.app.inject({
        method: 'DELETE',
        url: `/api/v1/remote-lists/tokens/${token.id}`,
        headers: { cookie: noPerms },
      });
      expect(revoke.statusCode).toBe(403);
      const [row] = await h.db
        .select({ revokedAt: remoteListTokens.revokedAt })
        .from(remoteListTokens)
        .where(eq(remoteListTokens.id, token.id));
      expect(row?.revokedAt).toBeNull();
    }
    const unknown = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/remote-lists/tokens/${uuidv7()}`,
      headers: { cookie: ownerCookie },
    });
    expect(unknown.statusCode).toBe(404);
  });

  it('lets a role with the matching permission create and revoke its own kind', async () => {
    const banCookie = await seedPrivilegedCookie({
      canAssignRoles: false,
      squadPermissions: ['ban'],
    });
    const token = await createToken('bans', undefined, banCookie);
    const revoke = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/remote-lists/tokens/${token.id}`,
      headers: { cookie: banCookie },
    });
    expect(revoke.statusCode).toBe(204);
  });
});

describe('a forced Admins.cfg sync of a server that pulls the admin list', () => {
  it('answers 409 instead of silently succeeding, and still accepts it while the server is not pulling', async () => {
    const serverId = await seedServer('Force Sync', { adminsVia: true });
    const sync = () =>
      h.app.inject({
        method: 'POST',
        url: `/api/v1/admins-cfg/sync?server_id=${serverId}`,
        headers: { cookie: ownerCookie },
      });
    expect((await sync()).statusCode).toBe(200);

    const token = await createToken('admins', serverId);
    await fetchList('admins.cfg', token.token);
    const refused = await sync();
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({ error: 'admins_via_remote_list' });
  });
});

describe('banning a player who is not on a server that pulls the ban list', () => {
  it('succeeds as a ledger and list ban when the kick finds no player', async () => {
    const serverId = await seedServer('Offline Ban', { bansVia: true });
    const token = await createToken('bans', serverId);
    await fetchList('bans.cfg', token.token);
    vi.mocked(sendRconCommandViaWorker).mockResolvedValue(playerNotFoundOutcome());

    const target = await seedPlayer();
    const res = await postBan(target.id, serverId);
    expect(res.statusCode).toBe(200);
    expect(sendRconCommandViaWorker).toHaveBeenCalledWith(
      h.redis,
      expect.objectContaining({ command: 'AdminKick' }),
    );
    const rows = await h.db
      .select({ context: moderationActions.context })
      .from(moderationActions)
      .where(eq(moderationActions.playerId, target.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.context).toMatchObject({
      enforced_via: 'remote_list',
      kick_reply_verdict: 'rejected',
      kick_reply_code: 'player_not_found',
    });
    // The ban stands, so no key may read as a rejected ban: only the kick step carries the word.
    expect(rows[0]?.context).not.toHaveProperty('reply_verdict');
    expect(rows[0]?.context).not.toHaveProperty('reply_outcome');
    expect(rows[0]?.context).not.toHaveProperty('reply_code');
    expect((await fetchList('bans.cfg', token.token)).body).toContain(`${target.eosId}:`);
  });

  it('still fails when the kick says the player id is malformed, and records no ban', async () => {
    const serverId = await seedServer('Malformed Id Ban', { bansVia: true });
    const token = await createToken('bans', serverId);
    await fetchList('bans.cfg', token.token);
    vi.mocked(sendRconCommandViaWorker).mockResolvedValue(
      playerNotFoundOutcome('Player Id is incorrect'),
    );

    const target = await seedPlayer();
    const res = await postBan(target.id, serverId);
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(
      await h.db
        .select({ id: moderationActions.id })
        .from(moderationActions)
        .where(eq(moderationActions.playerId, target.id)),
    ).toEqual([]);
    expect((await fetchList('bans.cfg', token.token)).body).not.toContain(`${target.eosId}:`);
  });

  it('still fails an AdminBan of an offline player on a server that does not pull', async () => {
    const serverId = await seedServer('Offline File Ban', { bansVia: false });
    vi.mocked(sendRconCommandViaWorker).mockResolvedValue(playerNotFoundOutcome());
    const target = await seedPlayer();
    const res = await postBan(target.id, serverId);
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(
      await h.db
        .select({ id: moderationActions.id })
        .from(moderationActions)
        .where(eq(moderationActions.playerId, target.id)),
    ).toEqual([]);
  });
});
