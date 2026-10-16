import {
  banExtensionRequests,
  moderationActions,
  players,
  rolePermissions,
  roleSquadPermissions,
  roles,
  servers,
} from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { invalidateAllPermissionCaches, invalidatePermissionCache } from '../../src/lib/rbac.js';
import { createSession } from '../../src/lib/sessions.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness, makeFakeBridge } from './harness.js';

vi.mock('../../src/lib/rcon-worker-command.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/rcon-worker-command.js')>()),
  sendRconCommandViaWorker: vi.fn(),
}));

import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import type { WorkerRconCommandOutcome } from '../../src/lib/rcon-worker-command.js';
import { sendRconCommandViaWorker } from '../../src/lib/rcon-worker-command.js';

const OWNER_STEAM = testSteamId(988000);
const REQUESTER_STEAM = testSteamId(988001);
const REVIEWER_STEAM = testSteamId(988002);
const KICKER_STEAM = testSteamId(988003);

let h: IntegrationHarness;
let serverId: string;
let requesterId: string;
let requesterCookie: string;
let reviewerCookie: string;
let kickerCookie: string;

function okOutcome(): WorkerRconCommandOutcome {
  return {
    attempted: true,
    ok: true,
    requestId: 'ban-ext-test-rcon',
    response: 'ok',
    via: 'worker-rcon',
  } as WorkerRconCommandOutcome;
}

/**
 * Seeds a panel-access role carrying the given live-Squad permissions plus
 * explicit `role_permissions` keys (the only way to hold `mod:ban_extend` —
 * it is deliberately not derived from any squad permission) and a player on
 * it, then returns a session cookie.
 */
async function seedActor(opts: {
  steamId64: bigint;
  squadPermissionKeys?: string[];
  panelPermissionKeys?: string[];
}): Promise<{ playerId: string; cookie: string }> {
  const roleId = uuidv7();
  await h.db.transaction(async (tx) => {
    await tx.insert(roles).values({
      id: roleId,
      name: `BanExt-${roleId}`,
      color: 'blue',
      isSystemRole: false,
      panelAccess: true,
    });
    for (const key of opts.squadPermissionKeys ?? []) {
      await tx.insert(roleSquadPermissions).values({ roleId, squadPermissionKey: key });
    }
    for (const key of opts.panelPermissionKeys ?? []) {
      await tx.insert(rolePermissions).values({ roleId, permissionKey: key });
    }
  });
  const stub = `Be${String(opts.steamId64).slice(-6)}`;
  const [row] = await h.db
    .insert(players)
    .values({
      steamId64: opts.steamId64,
      canonicalName: stub,
      canonicalNameNormalized: stub.toLowerCase(),
      eosId: `eos-${stub.toLowerCase()}`,
      roleId,
    })
    .returning({ id: players.id });
  if (!row) throw new Error('failed to seed ban-extension actor');
  invalidatePermissionCache(row.id);
  const { token } = await createSession(h.db, h.redis, {
    playerId: row.id,
    ip: null,
    userAgent: 'ban-ext-test',
    ttlMs: 21_600_000,
  });
  return { playerId: row.id, cookie: `__Host-sid=${token}` };
}

/** Seeds a player plus a `ban` (or other) moderation ledger row on `serverId`. */
async function seedBanAction(
  steamId64: bigint,
  name: string,
  opts: { actionType?: string; banLength?: string; reverted?: boolean } = {},
): Promise<{ playerId: string; actionId: string }> {
  const [player] = await h.db
    .insert(players)
    .values({
      steamId64,
      canonicalName: name,
      canonicalNameNormalized: name.toLowerCase(),
      eosId: `eos-${name.toLowerCase()}`,
    })
    .returning({ id: players.id });
  if (!player) throw new Error('failed to seed player');
  const [action] = await h.db
    .insert(moderationActions)
    .values({
      playerId: player.id,
      serverId,
      actionType: opts.actionType ?? 'ban',
      authorPlayerId: requesterId,
      reason: 'teamkill',
      context: { ban_length: opts.banLength ?? '7d' },
      revertedAt: opts.reverted ? new Date() : null,
      revertedBy: opts.reverted ? requesterId : null,
    })
    .returning({ id: moderationActions.id });
  if (!action) throw new Error('failed to seed moderation action');
  return { playerId: player.id, actionId: action.id };
}

async function createRequest(cookie: string, payload: Record<string, unknown>) {
  return h.app.inject({
    method: 'POST',
    url: '/api/v1/ban-extensions',
    headers: { cookie, 'content-type': 'application/json' },
    payload: JSON.stringify(payload),
  });
}

async function decide(cookie: string, id: string, payload: Record<string, unknown>) {
  return h.app.inject({
    method: 'PATCH',
    url: `/api/v1/ban-extensions/${id}`,
    headers: { cookie, 'content-type': 'application/json' },
    payload: JSON.stringify(payload),
  });
}

beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: OWNER_STEAM },
    bridge: makeFakeBridge(),
  });

  serverId = uuidv7();
  await h.db
    .insert(servers)
    .values({ id: serverId, displayName: 'BanExt Test Server', slug: `banext-${serverId}` });

  // Модератор без perma-права: банить может, продления только запрашивает.
  const requester = await seedActor({ steamId64: REQUESTER_STEAM, squadPermissionKeys: ['ban'] });
  requesterId = requester.playerId;
  requesterCookie = requester.cookie;
  // Рецензент: то же squad-'ban' + явный role_permissions 'mod:ban_extend'.
  reviewerCookie = (
    await seedActor({
      steamId64: REVIEWER_STEAM,
      squadPermissionKeys: ['ban'],
      panelPermissionKeys: ['mod:ban_extend'],
    })
  ).cookie;
  kickerCookie = (await seedActor({ steamId64: KICKER_STEAM, squadPermissionKeys: ['kick'] }))
    .cookie;
}, 60_000);

afterAll(async () => {
  invalidateAllPermissionCaches();
  if (h) await h.cleanup();
}, 60_000);

beforeEach(async () => {
  vi.mocked(sendRconCommandViaWorker).mockReset().mockResolvedValue(okOutcome());
  await h.db.delete(banExtensionRequests);
});

describeIfDb('POST /api/v1/ban-extensions', () => {
  it('401 without a session', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/ban-extensions',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({}),
    });
    expect(res.statusCode).toBe(401);
  });

  it('403 for a role without the ban squad permission', async () => {
    const res = await createRequest(kickerCookie, {
      moderation_action_id: uuidv7(),
      ban_length: '30d',
      reason: 'test',
    });
    expect(res.statusCode).toBe(403);
  });

  it('201 creates a pending request on an active ban', async () => {
    const { actionId } = await seedBanAction(testSteamId(988100), 'ExtTarget100');
    const res = await createRequest(requesterCookie, {
      moderation_action_id: actionId,
      ban_length: '30d',
      reason: 'рецидивист',
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as {
      id: string;
      number: number;
      status: string;
      ban_length: string;
      player: { name: string };
      requested_by: { name: string };
      server: { name: string };
      moderation_action: { ban_length: string };
    };
    expect(body.status).toBe('pending');
    expect(body.ban_length).toBe('30d');
    expect(body.number).toBeGreaterThan(0);
    expect(body.player.name).toBe('ExtTarget100');
    expect(body.moderation_action.ban_length).toBe('7d');
    expect(body.server.name).toBe('BanExt Test Server');
  });

  it('409 request_already_pending on a second request for the same ban', async () => {
    const { actionId } = await seedBanAction(testSteamId(988101), 'ExtTarget101');
    const first = await createRequest(requesterCookie, {
      moderation_action_id: actionId,
      ban_length: '0',
      reason: 'первый',
    });
    expect(first.statusCode).toBe(201);
    const second = await createRequest(requesterCookie, {
      moderation_action_id: actionId,
      ban_length: '30d',
      reason: 'второй',
    });
    expect(second.statusCode).toBe(409);
    expect((second.json() as { error: string }).error).toBe('request_already_pending');
  });

  it('400 action_not_extendable for a non-ban action', async () => {
    const { actionId } = await seedBanAction(testSteamId(988102), 'ExtTarget102', {
      actionType: 'warn',
    });
    const res = await createRequest(requesterCookie, {
      moderation_action_id: actionId,
      ban_length: '30d',
      reason: 'warn не бан',
    });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: string }).error).toBe('action_not_extendable');
  });

  it('409 action_reverted for a reverted ban', async () => {
    const { actionId } = await seedBanAction(testSteamId(988103), 'ExtTarget103', {
      reverted: true,
    });
    const res = await createRequest(requesterCookie, {
      moderation_action_id: actionId,
      ban_length: '30d',
      reason: 'бан снят',
    });
    expect(res.statusCode).toBe(409);
    expect((res.json() as { error: string }).error).toBe('action_reverted');
  });

  it('404 for an unknown moderation action', async () => {
    const res = await createRequest(requesterCookie, {
      moderation_action_id: uuidv7(),
      ban_length: '30d',
      reason: 'нет такого',
    });
    expect(res.statusCode).toBe(404);
    expect((res.json() as { error: string }).error).toBe('moderation_action_not_found');
  });
});

describeIfDb('GET /api/v1/ban-extensions', () => {
  it('403 for a requester role without mod:ban_extend', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/ban-extensions',
      headers: { cookie: requesterCookie },
    });
    expect(res.statusCode).toBe(403);
  });

  it('200 lists requests for a reviewer, filtered by status', async () => {
    const { actionId } = await seedBanAction(testSteamId(988110), 'ExtTarget110');
    await createRequest(requesterCookie, {
      moderation_action_id: actionId,
      ban_length: '0',
      reason: 'очередь',
    });
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/ban-extensions?status=pending',
      headers: { cookie: reviewerCookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { items: Array<{ status: string }>; total: number };
    expect(body.total).toBe(1);
    expect(body.items[0]?.status).toBe('pending');
  });

  it('404 on an unknown id, 200 with the row for the reviewer', async () => {
    const missing = await h.app.inject({
      method: 'GET',
      url: `/api/v1/ban-extensions/${uuidv7()}`,
      headers: { cookie: reviewerCookie },
    });
    expect(missing.statusCode).toBe(404);

    const { actionId } = await seedBanAction(testSteamId(988111), 'ExtTarget111');
    const created = await createRequest(requesterCookie, {
      moderation_action_id: actionId,
      ban_length: '30d',
      reason: 'деталь',
    });
    const { id } = created.json() as { id: string };
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/ban-extensions/${id}`,
      headers: { cookie: reviewerCookie },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { id: string }).id).toBe(id);
  });
});

describeIfDb('PATCH /api/v1/ban-extensions/:id', () => {
  it('403 for a requester role without mod:ban_extend', async () => {
    const { actionId } = await seedBanAction(testSteamId(988120), 'ExtTarget120');
    const created = await createRequest(requesterCookie, {
      moderation_action_id: actionId,
      ban_length: '30d',
      reason: 'сам себе не судья',
    });
    const { id } = created.json() as { id: string };
    const res = await decide(requesterCookie, id, { action: 'approve' });
    expect(res.statusCode).toBe(403);
    expect(vi.mocked(sendRconCommandViaWorker)).not.toHaveBeenCalled();
  });

  it('reject marks the request decided without touching the game server', async () => {
    const { actionId } = await seedBanAction(testSteamId(988121), 'ExtTarget121');
    const created = await createRequest(requesterCookie, {
      moderation_action_id: actionId,
      ban_length: '30d',
      reason: 'спорно',
    });
    const { id } = created.json() as { id: string };

    const res = await decide(reviewerCookie, id, {
      action: 'reject',
      decision_note: 'нет оснований',
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      status: string;
      decision_note: string;
      decided_by: { name: string };
    };
    expect(body.status).toBe('rejected');
    expect(body.decision_note).toBe('нет оснований');
    expect(vi.mocked(sendRconCommandViaWorker)).not.toHaveBeenCalled();
  });

  it('approve enforces AdminBan with the requested length and records applied_action_id', async () => {
    const { actionId } = await seedBanAction(testSteamId(988122), 'ExtTarget122');
    const created = await createRequest(requesterCookie, {
      moderation_action_id: actionId,
      ban_length: '30d',
      reason: 'продлить до пермача',
    });
    const { id } = created.json() as { id: string };

    const res = await decide(reviewerCookie, id, { action: 'approve' });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { status: string; applied_action_id: string | null };
    expect(body.status).toBe('approved');
    expect(body.applied_action_id).not.toBeNull();

    // Свежий AdminBan ушёл на сервер с запрошенным сроком.
    const rconCalls = vi.mocked(sendRconCommandViaWorker).mock.calls;
    expect(rconCalls).toHaveLength(1);
    expect(rconCalls[0]![1]).toMatchObject({
      serverId,
      command: 'AdminBan',
      args: [expect.any(String), '30d', expect.stringContaining('Продление бана #')],
    });

    // И в журнале появилась новая ban-запись.
    const [applied] = await h.db
      .select({ actionType: moderationActions.actionType, context: moderationActions.context })
      .from(moderationActions)
      .where(eq(moderationActions.id, body.applied_action_id as string))
      .limit(1);
    expect(applied?.actionType).toBe('ban');
    expect((applied?.context as { ban_length?: string }).ban_length).toBe('30d');
  });

  it('two concurrent approvals apply exactly one AdminBan', async () => {
    const { actionId } = await seedBanAction(testSteamId(988126), 'ExtTarget126');
    const created = await createRequest(requesterCookie, {
      moderation_action_id: actionId,
      ban_length: '0',
      reason: 'гонка апрувов',
    });
    const { id } = created.json() as { id: string };

    const [first, second] = await Promise.all([
      decide(reviewerCookie, id, { action: 'approve' }),
      decide(reviewerCookie, id, { action: 'approve' }),
    ]);

    // One side claims pending->applying; the other loses the CAS and bails
    // before any RCON call, so exactly one AdminBan can exist.
    const codes = [first.statusCode, second.statusCode].sort();
    expect(codes).toEqual([200, 409]);
    expect(vi.mocked(sendRconCommandViaWorker)).toHaveBeenCalledTimes(1);
  });

  it('409 request_already_decided on a second decision', async () => {
    const { actionId } = await seedBanAction(testSteamId(988123), 'ExtTarget123');
    const created = await createRequest(requesterCookie, {
      moderation_action_id: actionId,
      ban_length: '30d',
      reason: 'гонка',
    });
    const { id } = created.json() as { id: string };

    const first = await decide(reviewerCookie, id, { action: 'reject' });
    expect(first.statusCode).toBe(200);
    const second = await decide(reviewerCookie, id, { action: 'approve' });
    expect(second.statusCode).toBe(409);
    expect((second.json() as { error: string }).error).toBe('request_already_decided');
  });

  it('409 action_reverted when the ban was lifted after the request was filed', async () => {
    const { actionId } = await seedBanAction(testSteamId(988124), 'ExtTarget124');
    const created = await createRequest(requesterCookie, {
      moderation_action_id: actionId,
      ban_length: '30d',
      reason: 'а бан уже сняли',
    });
    const { id } = created.json() as { id: string };
    await h.db
      .update(moderationActions)
      .set({ revertedAt: new Date(), revertedBy: requesterId })
      .where(eq(moderationActions.id, actionId));

    const res = await decide(reviewerCookie, id, { action: 'approve' });
    expect(res.statusCode).toBe(409);
    expect((res.json() as { error: string }).error).toBe('action_reverted');
    expect(vi.mocked(sendRconCommandViaWorker)).not.toHaveBeenCalled();
  });

  it('502 when enforcement fails leaves the request pending', async () => {
    vi.mocked(sendRconCommandViaWorker).mockResolvedValue({
      attempted: true,
      ok: false,
      requestId: 'ban-ext-fail',
      reason: 'timeout',
      via: 'worker-rcon',
    } as WorkerRconCommandOutcome);
    const { actionId } = await seedBanAction(testSteamId(988125), 'ExtTarget125');
    const created = await createRequest(requesterCookie, {
      moderation_action_id: actionId,
      ban_length: '30d',
      reason: 'rcon упал',
    });
    const { id } = created.json() as { id: string };

    const res = await decide(reviewerCookie, id, { action: 'approve' });
    expect(res.statusCode).toBe(502);
    expect((res.json() as { error: string }).error).toBe('action_failed');

    const [row] = await h.db
      .select({ status: banExtensionRequests.status })
      .from(banExtensionRequests)
      .where(eq(banExtensionRequests.id, id))
      .limit(1);
    expect(row?.status).toBe('pending');
  });
});
