import {
  clanMembers,
  clans,
  events,
  moderationActions,
  players,
  remoteListTokens,
  roleSquadPermissions,
  roles,
  serverLogSources,
  servers,
} from '@squad/db/schema';
import { PANEL_CONFIGS_ROOT } from '@squad/shared-config';
import { eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { invalidateAllPermissionCaches, invalidatePermissionCache } from '../../src/lib/rbac.js';
import { createSession } from '../../src/lib/sessions.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import {
  assertAuditRow,
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from './harness.js';

vi.mock('../../src/lib/rcon-worker-command.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/rcon-worker-command.js')>()),
  sendRconCommandViaWorker: vi.fn(),
}));

import { sendRconCommandViaWorker } from '../../src/lib/rcon-worker-command.js';

/**
 * Issue #196 phase 4 through the real wiring (Fastify app, Postgres, Redis): the reconciliation
 * states of the effective-bans view (`unknown`, `mismatch`), adopting an unmanaged ban into the
 * ledger, and the effective-admins view. Only worker-rcon is replaced; the fake bridge records
 * every game-file access.
 */

const OWNER_STEAM = testSteamId(962001);
const MODERATOR_STEAM = testSteamId(962002);
const KICKER_STEAM = testSteamId(962003);
const HOUR = 3_600_000;
const UNKNOWN_PLAYER_EOS = 'ffff0000ffff0000ffff0000ffff0000';

let h: IntegrationHarness;
let ownerCookie: string;
let moderatorId: string;
let moderatorCookie: string;
let kickerCookie: string;
let seedCounter = 962100;

async function seedRoleHolder(opts: {
  steamId64: bigint;
  name: string;
  squadPermissions: string[];
  eosId: string;
}): Promise<{ id: string; cookie: string }> {
  const roleId = uuidv7();
  await h.db.insert(roles).values({ id: roleId, name: `${opts.name}Role`, panelAccess: true });
  await h.db
    .insert(roleSquadPermissions)
    .values(opts.squadPermissions.map((squadPermissionKey) => ({ roleId, squadPermissionKey })));
  const [player] = await h.db
    .insert(players)
    .values({
      steamId64: opts.steamId64,
      eosId: opts.eosId,
      canonicalName: opts.name,
      canonicalNameNormalized: opts.name.toLowerCase(),
      roleId,
    })
    .returning({ id: players.id });
  if (!player) throw new Error('role holder seed failed');
  invalidatePermissionCache(player.id);
  const { token } = await createSession(h.db, h.redis, {
    playerId: player.id,
    ip: null,
    userAgent: 'remote-list-phase4',
    ttlMs: 21_600_000,
  });
  return { id: player.id, cookie: `__Host-sid=${token}` };
}

beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: OWNER_STEAM, canonicalName: 'RemoteListPhase4Owner' },
    bridge: makeFakeBridge(),
  });
  ownerCookie = await loginAsOwner(h);
  const moderator = await seedRoleHolder({
    steamId64: MODERATOR_STEAM,
    name: 'Phase4Moderator',
    squadPermissions: ['kick', 'ban'],
    eosId: '0002e10186d9414e8e15c66eb3dbf7e5',
  });
  moderatorId = moderator.id;
  moderatorCookie = moderator.cookie;
  kickerCookie = (
    await seedRoleHolder({
      steamId64: KICKER_STEAM,
      name: 'Phase4Kicker',
      squadPermissions: ['kick'],
      eosId: '0002e10186d9414e8e15c66eb3dbf7e6',
    })
  ).cookie;
}, 60_000);

beforeEach(() => {
  vi.mocked(sendRconCommandViaWorker).mockReset();
});

afterEach(() => {
  invalidateAllPermissionCaches();
});

afterAll(async () => {
  invalidateAllPermissionCaches();
  await h.cleanup();
}, 60_000);

async function seedServer(
  displayName: string,
  opts: { runtime?: 'container' | 'external'; adminsVia?: boolean } = {},
): Promise<string> {
  const id = uuidv7();
  await h.db.insert(servers).values({
    id,
    displayName,
    slug: `phase4-${id}`,
    runtime: opts.runtime ?? 'container',
    adminsViaRemoteList: opts.adminsVia ?? false,
  });
  return id;
}

async function seedPlayer(opts: { withEos?: boolean; roleId?: string; roleComment?: string } = {}) {
  const suffix = seedCounter++;
  const name = `Phase4Player${suffix}`;
  const steamId64 = testSteamId(suffix);
  const eosId = opts.withEos === false ? null : `0003${String(suffix).padStart(28, '0')}`;
  const [row] = await h.db
    .insert(players)
    .values({
      steamId64,
      eosId,
      canonicalName: name,
      canonicalNameNormalized: name.toLowerCase(),
      roleId: opts.roleId,
      roleComment: opts.roleComment,
    })
    .returning({ id: players.id });
  if (!row) throw new Error('player seed failed');
  return { id: row.id, steamId64, name, eosId: eosId as string };
}

async function seedBanRow(opts: {
  playerId: string;
  serverId: string;
  context: Record<string, unknown>;
  createdAt?: Date;
}): Promise<string> {
  const [row] = await h.db
    .insert(moderationActions)
    .values({
      playerId: opts.playerId,
      serverId: opts.serverId,
      actionType: 'ban',
      authorPlayerId: moderatorId,
      reason: 'phase4 test',
      context: opts.context,
      createdAt: opts.createdAt ?? new Date(),
    })
    .returning({ id: moderationActions.id });
  if (!row) throw new Error('ban seed failed');
  return row.id;
}

async function seedObservation(
  serverId: string,
  target: { eosId: string; steamId64: bigint; name: string },
  opts: { expiresAt: Date | null; interval?: string; occurredAt?: Date },
): Promise<string> {
  const eventId = uuidv7();
  await h.db.insert(events).values({
    eventId,
    serverId,
    occurredAt: opts.occurredAt ?? new Date(),
    kind: 'ban.observed',
    version: 1,
    payload: {
      steam_id64: String(target.steamId64),
      eos_id: target.eosId,
      name: target.name,
      admin_label: 'IngameAdmin',
      source: 'ingame',
      interval: opts.interval ?? '1d',
      expires_at: opts.expiresAt?.toISOString() ?? null,
    },
  });
  return eventId;
}

interface EffectiveBanBody {
  log_observation: string;
  bans: Array<{
    name: string;
    state: string;
    provenance: string;
    enforced_via: string | null;
    moderation_action_id: string | null;
    observation_event_id: string | null;
    observed_admin_label: string | null;
    expires_at: string | null;
  }>;
}

async function getEffectiveBans(serverId: string): Promise<EffectiveBanBody> {
  const res = await h.app.inject({
    method: 'GET',
    url: `/api/v1/servers/${serverId}/bans/effective`,
    headers: { cookie: ownerCookie },
  });
  expect(res.statusCode).toBe(200);
  return res.json() as EffectiveBanBody;
}

function adopt(
  serverId: string,
  observationEventId: string,
  cookie = moderatorCookie,
  reason = 'adopted after review',
) {
  return h.app.inject({
    method: 'POST',
    url: `/api/v1/servers/${serverId}/bans/adopt`,
    headers: { cookie, 'content-type': 'application/json' },
    payload: JSON.stringify({ observation_event_id: observationEventId, reason }),
  });
}

function bansCfgPath(serverId: string): string {
  return `${PANEL_CONFIGS_ROOT}/${serverId}/ServerConfig/Bans.cfg`;
}

describe('effective bans: reconciliation states', () => {
  it('reports unknown, not ledger_only, for a Bans.cfg ban on a server nothing can observe', async () => {
    const serverId = await seedServer('Phase4 Unknown', { runtime: 'external' });
    const target = await seedPlayer();
    await seedBanRow({ playerId: target.id, serverId, context: { ban_length: '0' } });

    const withoutLogSource = await getEffectiveBans(serverId);
    expect(withoutLogSource.log_observation).toBe('none');
    expect(withoutLogSource.bans.map((ban) => ban.state)).toEqual(['unknown']);

    await h.db.insert(serverLogSources).values({
      serverId,
      sshHost: 'game.example.test',
      sshUser: 'squad',
      sshPrivateKeyEncrypted: Buffer.from('x'),
      sshPublicKey: 'ssh-ed25519 AAAA test',
      logPath: '/srv/SquadGame.log',
    });
    const withLogSource = await getEffectiveBans(serverId);
    expect(withLogSource.bans.map((ban) => ban.state)).toEqual(['ledger_only']);
  });

  it('keeps a list-held ban out of unknown: the token fetch decides', async () => {
    const serverId = await seedServer('Phase4 List Held', { runtime: 'external' });
    const target = await seedPlayer();
    await seedBanRow({
      playerId: target.id,
      serverId,
      context: { ban_length: '0', enforced_via: 'remote_list' },
    });
    expect((await getEffectiveBans(serverId)).bans.map((ban) => ban.state)).toEqual([
      'ledger_only',
    ]);
  });

  it('flags a linked ban whose logged expiry differs beyond the tolerance, and only then', async () => {
    const serverId = await seedServer('Phase4 Mismatch');
    const issued = new Date(Date.now() - HOUR);
    const ledgerExpiry = new Date(issued.getTime() + 24 * HOUR);

    const matching = await seedPlayer();
    const matchingEvent = await seedObservation(serverId, matching, {
      expiresAt: new Date(ledgerExpiry.getTime() + 3_000),
      occurredAt: issued,
    });
    await seedBanRow({
      playerId: matching.id,
      serverId,
      createdAt: issued,
      context: {
        ban_length: '1d',
        expires_at: ledgerExpiry.toISOString(),
        game_observed_event_id: matchingEvent,
        game_observed_at: issued.toISOString(),
      },
    });

    const shorter = await seedPlayer();
    const shorterEvent = await seedObservation(serverId, shorter, {
      expiresAt: new Date(ledgerExpiry.getTime() - 60_000),
      occurredAt: issued,
    });
    await seedBanRow({
      playerId: shorter.id,
      serverId,
      createdAt: issued,
      context: {
        ban_length: '1d',
        expires_at: ledgerExpiry.toISOString(),
        game_observed_event_id: shorterEvent,
        game_observed_at: issued.toISOString(),
      },
    });

    const permanentInGame = await seedPlayer();
    const permanentEvent = await seedObservation(serverId, permanentInGame, {
      expiresAt: null,
      interval: '0',
      occurredAt: issued,
    });
    await seedBanRow({
      playerId: permanentInGame.id,
      serverId,
      createdAt: issued,
      context: {
        ban_length: '1d',
        expires_at: ledgerExpiry.toISOString(),
        game_observed_event_id: permanentEvent,
        game_observed_at: issued.toISOString(),
      },
    });

    const states = new Map(
      (await getEffectiveBans(serverId)).bans.map((ban) => [ban.name, ban.state]),
    );
    expect(states.get(matching.name)).toBe('enforced');
    expect(states.get(shorter.name)).toBe('mismatch');
    expect(states.get(permanentInGame.name)).toBe('mismatch');
  });
});

describe('POST /api/v1/servers/:id/bans/adopt', () => {
  it('turns an unmanaged ban into a ledger ban without any RCON command or game-file access', async () => {
    const serverId = await seedServer('Phase4 Adopt');
    const target = await seedPlayer();
    const expiresAt = new Date(Date.now() + 5 * HOUR);
    const eventId = await seedObservation(serverId, target, { expiresAt, interval: '5h' });
    const bridgeAccess: string[] = [];
    const bridge = h.bridge as unknown as Record<string, (p: { path: string }) => Promise<unknown>>;
    const originals = { read: bridge.fileRead, write: bridge.fileAtomicWrite };
    bridge.fileRead = async (p) => {
      bridgeAccess.push(p.path);
      return originals.read?.(p);
    };
    bridge.fileAtomicWrite = async (p) => {
      bridgeAccess.push(p.path);
      return originals.write?.(p);
    };

    let response: Awaited<ReturnType<typeof adopt>>;
    try {
      const before = await getEffectiveBans(serverId);
      expect(before.bans).toHaveLength(1);
      expect(before.bans[0]).toMatchObject({
        state: 'unmanaged',
        observation_event_id: eventId,
        observed_admin_label: 'IngameAdmin',
      });

      response = await adopt(serverId, eventId);
    } finally {
      bridge.fileRead = originals.read as never;
      bridge.fileAtomicWrite = originals.write as never;
    }
    expect(response.statusCode).toBe(201);
    const body = response.json() as { moderation_action_id: string; player_id: string };
    expect(body.player_id).toBe(target.id);
    expect(vi.mocked(sendRconCommandViaWorker)).not.toHaveBeenCalled();
    expect(bridgeAccess).toEqual([]);

    const [row] = await h.db
      .select()
      .from(moderationActions)
      .where(eq(moderationActions.id, body.moderation_action_id));
    expect(row).toMatchObject({
      playerId: target.id,
      serverId,
      actionType: 'ban',
      authorPlayerId: moderatorId,
      reason: 'adopted after review',
      revertedAt: null,
    });
    expect(row?.context).toMatchObject({
      ban_length: '5h',
      expires_at: expiresAt.toISOString(),
      enforced_via: 'bans_cfg',
      source: 'adopted',
      target: target.eosId,
      game_observed_event_id: eventId,
      adopted_from: { admin_label: 'IngameAdmin', source: 'ingame', interval: '5h' },
    });
    await assertAuditRow(h, {
      action: 'moderation.adopt_ban',
      resource: 'player',
      targetId: target.id,
      statusCode: 201,
    });

    const after = await getEffectiveBans(serverId);
    expect(after.bans).toHaveLength(1);
    expect(after.bans[0]).toMatchObject({
      provenance: 'panel',
      moderation_action_id: body.moderation_action_id,
      enforced_via: 'bans_cfg',
      expires_at: expiresAt.toISOString(),
    });
    expect(after.bans[0]?.state).not.toBe('unmanaged');

    const card = await h.app.inject({
      method: 'GET',
      url: `/api/v1/players/${target.id}/moderation-actions?active_bans=true`,
      headers: { cookie: ownerCookie },
    });
    expect(
      (card.json() as { actions: Array<{ id: string }> }).actions.map((action) => action.id),
    ).toContain(body.moderation_action_id);
  });

  it('adopts a permanent in-game ban as permanent', async () => {
    const serverId = await seedServer('Phase4 Adopt Permanent');
    const target = await seedPlayer();
    const eventId = await seedObservation(serverId, target, { expiresAt: null, interval: '0' });
    expect((await adopt(serverId, eventId)).statusCode).toBe(201);
    const ban = (await getEffectiveBans(serverId)).bans[0];
    expect(ban?.expires_at).toBeNull();
    expect(ban?.provenance).toBe('panel');
  });

  it('creates one row when the same observation is adopted twice at once', async () => {
    const serverId = await seedServer('Phase4 Adopt Race');
    const target = await seedPlayer();
    const eventId = await seedObservation(serverId, target, { expiresAt: null, interval: '0' });
    const results = await Promise.all([adopt(serverId, eventId), adopt(serverId, eventId)]);
    expect(results.map((res) => res.statusCode).sort()).toEqual([201, 409]);
    const rows = await h.db
      .select({ id: moderationActions.id })
      .from(moderationActions)
      .where(eq(moderationActions.playerId, target.id));
    expect(rows).toHaveLength(1);
  });

  it('refuses a second adoption of the same observation as already_adopted', async () => {
    const serverId = await seedServer('Phase4 Adopt Twice');
    const target = await seedPlayer();
    const eventId = await seedObservation(serverId, target, { expiresAt: null, interval: '0' });
    expect((await adopt(serverId, eventId)).statusCode).toBe(201);
    const second = await adopt(serverId, eventId);
    expect(second.statusCode).toBe(409);
    expect(second.json()).toEqual({ error: 'already_adopted' });
  });

  it('refuses what is not an unmanaged ban of this server', async () => {
    const serverA = await seedServer('Phase4 Refuse A');
    const serverB = await seedServer('Phase4 Refuse B');
    const lapsed = await seedPlayer();
    const lapsedEvent = await seedObservation(serverA, lapsed, {
      expiresAt: new Date(Date.now() - HOUR),
    });
    const otherServer = await seedPlayer();
    const otherServerEvent = await seedObservation(serverB, otherServer, { expiresAt: null });

    for (const [serverId, eventId] of [
      [serverA, lapsedEvent],
      [serverA, otherServerEvent],
      [serverA, uuidv7()],
    ] as const) {
      const res = await adopt(serverId, eventId);
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'unmanaged_ban_not_found' });
    }
    expect((await adopt(uuidv7(), lapsedEvent)).json()).toEqual({ error: 'server_not_found' });
  });

  it('refuses a player the panel has never seen, and does not create one', async () => {
    const serverId = await seedServer('Phase4 Unknown Player');
    const eventId = await seedObservation(
      serverId,
      { eosId: UNKNOWN_PLAYER_EOS, steamId64: testSteamId(962999), name: 'Stranger' },
      { expiresAt: null },
    );
    const res = await adopt(serverId, eventId);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'player_unknown' });
    const created = await h.db
      .select({ id: players.id })
      .from(players)
      .where(eq(players.eosId, UNKNOWN_PLAYER_EOS));
    expect(created).toEqual([]);
  });

  it('refuses a player who already has a ban in force in the ledger on this server', async () => {
    const serverId = await seedServer('Phase4 Duplicate');
    const target = await seedPlayer();
    await seedBanRow({ playerId: target.id, serverId, context: { ban_length: '0' } });
    const eventId = await seedObservation(serverId, target, {
      expiresAt: null,
      occurredAt: new Date(Date.now() - 6 * HOUR),
    });
    const res = await adopt(serverId, eventId);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'ledger_ban_exists' });
  });

  it('needs the permanent-ban permission and the Squad ban permission, and a session', async () => {
    const serverId = await seedServer('Phase4 Auth');
    const target = await seedPlayer();
    const eventId = await seedObservation(serverId, target, { expiresAt: null });
    expect((await adopt(serverId, eventId, kickerCookie)).statusCode).toBe(403);
    const anonymous = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/bans/adopt`,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ observation_event_id: eventId, reason: 'x' }),
    });
    expect(anonymous.statusCode).toBe(401);
    const rows = await h.db
      .select({ id: moderationActions.id })
      .from(moderationActions)
      .where(eq(moderationActions.playerId, target.id));
    expect(rows).toEqual([]);
  });

  it('rejects an empty reason and a malformed event id', async () => {
    const serverId = await seedServer('Phase4 Validation');
    expect((await adopt(serverId, uuidv7(), moderatorCookie, '   ')).statusCode).toBe(400);
    expect((await adopt(serverId, 'not-a-uuid')).statusCode).toBe(400);
  });

  it('lets the adopted ban be removed from Bans.cfg through the ordinary revert', async () => {
    const serverId = await seedServer('Phase4 Adopt Revert');
    const target = await seedPlayer();
    h.bridge.files.set(
      bansCfgPath(serverId),
      Buffer.from(`N/A Banned:${target.eosId}:0 //ingame\nBanned:76561198000000000:0\n`, 'utf-8'),
    );
    const eventId = await seedObservation(serverId, target, { expiresAt: null, interval: '0' });
    const adopted = (await adopt(serverId, eventId)).json() as { moderation_action_id: string };

    const revert = await h.app.inject({
      method: 'POST',
      url: `/api/v1/moderation-actions/${adopted.moderation_action_id}/revert`,
      headers: { cookie: moderatorCookie, 'content-type': 'application/json' },
      payload: JSON.stringify({ reason: 'lifted' }),
    });
    expect(revert.statusCode).toBe(200);
    expect(revert.json()).toMatchObject({ removed_lines: 1 });
    expect(h.bridge.files.get(bansCfgPath(serverId))?.toString('utf-8')).toBe(
      'Banned:76561198000000000:0\n',
    );
    expect((await getEffectiveBans(serverId)).bans).toEqual([]);
  });
});

describe('GET /api/v1/servers/:id/admins/effective', () => {
  interface AdminsBody {
    delivery: string;
    runtime: string;
    admins_via_remote_list: boolean;
    pull: { token_count: number; last_fetched_at: string | null; pulling: boolean };
    groups_count: number;
    admins_count: number;
    groups: Array<{
      name: string;
      permissions: string[];
      in_list: boolean;
      skip_reason: string | null;
    }>;
    admins: Array<{
      eos_id: string | null;
      steam_id64: string | null;
      player_id: string | null;
      name: string | null;
      role: string;
      permissions: string[];
      comment: string | null;
      source: string;
      in_list: boolean;
      skip_reason: string | null;
    }>;
  }

  function getEffectiveAdmins(serverId: string, cookie = ownerCookie) {
    return h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${serverId}/admins/effective`,
      headers: { cookie },
    });
  }

  async function seedAdminToken(serverId: string, fetchedAt: Date | null) {
    const id = uuidv7();
    await h.db.insert(remoteListTokens).values({
      id,
      kind: 'admins',
      label: 'phase4',
      tokenHash: `phase4-${id}`,
      serverId,
      lastFetchedAt: fetchedAt,
      createdByPlayerId: moderatorId,
    });
    return id;
  }

  it('lists groups and admins with their identity, and says why an entry is not in the list', async () => {
    const serverId = await seedServer('Phase4 Admins');
    const listedRole = uuidv7();
    const emptyRole = uuidv7();
    const unsafeRole = uuidv7();
    await h.db.insert(roles).values([
      { id: listedRole, name: 'Phase4 Admin Group', panelAccess: true },
      { id: emptyRole, name: 'Phase4 NoPerms', panelAccess: true },
      { id: unsafeRole, name: 'Phase4:Unsafe', panelAccess: true },
    ]);
    await h.db.insert(roleSquadPermissions).values([
      { roleId: listedRole, squadPermissionKey: 'kick' },
      { roleId: listedRole, squadPermissionKey: 'ban' },
      { roleId: unsafeRole, squadPermissionKey: 'kick' },
    ]);
    const listed = await seedPlayer({ roleId: listedRole, roleComment: 'head admin' });
    const inEmpty = await seedPlayer({ roleId: emptyRole });
    const inUnsafe = await seedPlayer({ roleId: unsafeRole });
    const noEos = await seedPlayer({ withEos: false, roleId: listedRole });

    const res = await getEffectiveAdmins(serverId);
    expect(res.statusCode).toBe(200);
    const body = res.json() as AdminsBody;

    expect(body.groups.find((group) => group.name === 'Phase4 Admin Group')).toEqual({
      name: 'Phase4 Admin Group',
      permissions: ['ban', 'kick'],
      in_list: true,
      skip_reason: null,
    });
    expect(body.groups.find((group) => group.name === 'Phase4 NoPerms')).toMatchObject({
      in_list: false,
      skip_reason: 'no_permissions',
    });
    expect(body.groups.find((group) => group.name === 'Phase4:Unsafe')).toMatchObject({
      in_list: false,
      skip_reason: 'unsafe_role_name',
    });

    const byPlayer = new Map(body.admins.map((admin) => [admin.player_id, admin]));
    expect(byPlayer.get(listed.id)).toMatchObject({
      eos_id: listed.eosId,
      steam_id64: String(listed.steamId64),
      name: listed.name,
      role: 'Phase4 Admin Group',
      permissions: ['ban', 'kick'],
      comment: 'head admin',
      source: 'role',
      in_list: true,
      skip_reason: null,
    });
    expect(byPlayer.get(inEmpty.id)).toMatchObject({
      in_list: false,
      skip_reason: 'role_not_listed',
    });
    expect(byPlayer.get(inUnsafe.id)).toMatchObject({
      in_list: false,
      skip_reason: 'role_not_listed',
    });
    expect(byPlayer.get(noEos.id)).toMatchObject({
      eos_id: null,
      in_list: false,
      skip_reason: 'no_eos_id',
    });

    const listedAdmins = body.admins.filter((admin) => admin.in_list);
    expect(body.admins_count).toBe(listedAdmins.length);
    expect(body.groups_count).toBe(
      body.groups.filter((group) => group.in_list).length +
        (listedAdmins.some((admin) => admin.source === 'clan_priority') ? 1 : 0),
    );
  });

  it('matches the Admin= lines the remote list serves', async () => {
    const serverId = await seedServer('Phase4 Admins Match');
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/remote-lists/tokens',
      headers: { cookie: ownerCookie },
      payload: { kind: 'admins', label: 'served' },
    });
    const { token } = created.json() as { token: string };
    const served = await h.app.inject({
      method: 'GET',
      url: `/api/v1/public/remote-lists/admins.cfg?token=${encodeURIComponent(token)}`,
    });
    const adminLines = served.body.split(/\r?\n/).filter((line) => line.startsWith('Admin='));
    const groupLines = served.body.split(/\r?\n/).filter((line) => line.startsWith('Group='));

    const body = (await getEffectiveAdmins(serverId)).json() as AdminsBody;
    expect(body.admins_count).toBe(adminLines.length);
    expect(body.groups_count).toBe(groupLines.length);
    for (const admin of body.admins.filter((entry) => entry.in_list)) {
      expect(
        adminLines.some((line) => line.startsWith(`Admin=${admin.eos_id}:${admin.role}`)),
      ).toBe(true);
    }
  });

  it('adds clan-priority members under the ClanPriority group', async () => {
    const serverId = await seedServer('Phase4 Clan');
    const member = await seedPlayer();
    const clanId = uuidv7();
    await h.db.insert(clans).values({ id: clanId, name: 'Phase4 Clan' });
    const leader = await seedPlayer();
    await h.db.insert(clanMembers).values([
      { clanId, playerId: leader.id, memberRole: 'leader' },
      { clanId, playerId: member.id, memberRole: 'member', hasPriority: true },
    ]);

    const body = (await getEffectiveAdmins(serverId)).json() as AdminsBody;
    const entry = body.admins.find((admin) => admin.player_id === member.id);
    expect(entry).toMatchObject({
      eos_id: member.eosId,
      role: 'ClanPriority',
      permissions: ['reserve'],
      comment: 'clan:Phase4 Clan',
      source: 'clan_priority',
      in_list: true,
    });
  });

  it('keeps clan-priority members on reserve when a legacy role is named ClanPriority', async () => {
    const serverId = await seedServer('Phase4 Legacy Clan Role');
    const legacyRoleId = uuidv7();
    await h.db.insert(roles).values({ id: legacyRoleId, name: 'ClanPriority', panelAccess: true });
    await h.db
      .insert(roleSquadPermissions)
      .values({ roleId: legacyRoleId, squadPermissionKey: 'ban' });
    const clanId = uuidv7();
    await h.db.insert(clans).values({ id: clanId, name: 'Phase4 Legacy Clan' });
    const leader = await seedPlayer();
    const member = await seedPlayer();
    await h.db.insert(clanMembers).values([
      { clanId, playerId: leader.id, memberRole: 'leader' },
      { clanId, playerId: member.id, memberRole: 'member', hasPriority: true },
    ]);

    try {
      const body = (await getEffectiveAdmins(serverId)).json() as AdminsBody;
      expect(body.groups.find((group) => group.name === 'ClanPriority')).toMatchObject({
        in_list: false,
        skip_reason: 'unsafe_role_name',
      });
      expect(body.admins.find((admin) => admin.player_id === member.id)).toMatchObject({
        role: 'ClanPriority',
        permissions: ['reserve'],
        source: 'clan_priority',
        in_list: true,
      });
    } finally {
      await h.db.delete(roles).where(eq(roles.id, legacyRoleId));
    }
  });

  it('derives the delivery path from the runtime, the switch and the bound-token fetch', async () => {
    const container = await seedServer('Phase4 Delivery Container');
    const external = await seedServer('Phase4 Delivery External', { runtime: 'external' });
    const pullingContainer = await seedServer('Phase4 Delivery Pulling Container', {
      adminsVia: true,
    });
    const pullingExternal = await seedServer('Phase4 Delivery Pulling External', {
      runtime: 'external',
      adminsVia: true,
    });
    const switchOnNotPulling = await seedServer('Phase4 Delivery Stale', {
      runtime: 'external',
      adminsVia: true,
    });
    const pullingSwitchOff = await seedServer('Phase4 Delivery Pull Only');
    const fresh = new Date(Date.now() - 60_000);
    await seedAdminToken(pullingContainer, fresh);
    await seedAdminToken(pullingExternal, fresh);
    await seedAdminToken(switchOnNotPulling, new Date(Date.now() - 2 * HOUR));
    await seedAdminToken(pullingSwitchOff, fresh);

    const delivery = async (serverId: string) =>
      ((await getEffectiveAdmins(serverId)).json() as AdminsBody).delivery;
    expect(await delivery(container)).toBe('file');
    expect(await delivery(external)).toBe('none');
    expect(await delivery(pullingContainer)).toBe('remote_list');
    expect(await delivery(pullingExternal)).toBe('remote_list');
    expect(await delivery(switchOnNotPulling)).toBe('none');
    expect(await delivery(pullingSwitchOff)).toBe('file');

    const detail = (await getEffectiveAdmins(pullingContainer)).json() as AdminsBody;
    expect(detail).toMatchObject({
      admins_via_remote_list: true,
      runtime: 'container',
      pull: { token_count: 1, pulling: true, last_fetched_at: fresh.toISOString() },
    });
  });

  it('answers 403 without admin_group:view, 404 for an unknown server, 401 without a session', async () => {
    const serverId = await seedServer('Phase4 Admins Auth');
    const roleId = uuidv7();
    await h.db.insert(roles).values({
      id: roleId,
      name: 'Phase4NoAdminGroupView',
      panelAccess: true,
      explicitPermissions: true,
    });
    const viewer = await seedPlayer({ roleId });
    invalidatePermissionCache(viewer.id);
    const { token } = await createSession(h.db, h.redis, {
      playerId: viewer.id,
      ip: null,
      userAgent: 'phase4-no-admin-group-view',
      ttlMs: 21_600_000,
    });
    expect((await getEffectiveAdmins(serverId, `__Host-sid=${token}`)).statusCode).toBe(403);
    expect((await getEffectiveAdmins(uuidv7())).statusCode).toBe(404);
    const anonymous = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${serverId}/admins/effective`,
    });
    expect(anonymous.statusCode).toBe(401);
  });

  it('only reads the Admins.cfg of a panel-hosted server: no write, no other file, no RCON command', async () => {
    const serverId = await seedServer('Phase4 Admins No Access');
    const bridge = h.bridge as unknown as Record<string, (p: { path: string }) => Promise<unknown>>;
    const original = { read: bridge.fileRead, write: bridge.fileAtomicWrite };
    const read: string[] = [];
    const written: string[] = [];
    bridge.fileRead = async (p) => {
      read.push(p.path);
      return original.read?.(p);
    };
    bridge.fileAtomicWrite = async (p) => {
      written.push(p.path);
      return original.write?.(p);
    };
    try {
      expect((await getEffectiveAdmins(serverId)).statusCode).toBe(200);
    } finally {
      bridge.fileRead = original.read as never;
      bridge.fileAtomicWrite = original.write as never;
    }
    expect(read).toEqual([`${PANEL_CONFIGS_ROOT}/${serverId}/ServerConfig/Admins.cfg`]);
    expect(written).toEqual([]);
    expect(vi.mocked(sendRconCommandViaWorker)).not.toHaveBeenCalled();
  });
});
