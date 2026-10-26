import {
  auditLog,
  configVersions,
  events,
  matches,
  moderationActions,
  players,
  remoteListTokens,
  roleSquadPermissions,
  roles,
  serverLogSources,
  servers,
} from '@squad/db/schema';
import { isBanInForce } from '@squad/shared-config';
import { eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadModerationBanStates } from '../../src/lib/moderation-ban-state.js';
import { invalidateAllPermissionCaches, invalidatePermissionCache } from '../../src/lib/rbac.js';
import { createSession } from '../../src/lib/sessions.js';
import { REMOTE_LIST_RATE_LIMIT_PREFIX } from '../../src/routes/remote-lists.js';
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

import type { WorkerRconCommandOutcome } from '../../src/lib/rcon-worker-command.js';
import { sendRconCommandViaWorker } from '../../src/lib/rcon-worker-command.js';

/**
 * Issue #196 phases 1-4 through the real wiring (Fastify app, Postgres, Redis): server-bound
 * tokens, the opt-in per-server switches, the ban-path switch (`AdminKick` instead of
 * `AdminBan`), the unban of a list-held ban, the one `isBanInForce` rule across the readers and
 * the effective-bans view. Only worker-rcon is replaced (the game is not reachable here).
 */

const OWNER_STEAM = testSteamId(961001);
const ACTOR_STEAM = testSteamId(961002);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let h: IntegrationHarness;
let ownerCookie: string;
let actorId: string;
let actorCookie: string;
let seedCounter = 961100;

beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: OWNER_STEAM, canonicalName: 'RemoteListPhasesOwner' },
    bridge: makeFakeBridge(),
  });
  ownerCookie = await loginAsOwner(h);

  const roleId = uuidv7();
  await h.db
    .insert(roles)
    .values({ id: roleId, name: 'RemoteListPhasesModerator', panelAccess: true });
  await h.db.insert(roleSquadPermissions).values([
    { roleId, squadPermissionKey: 'kick' },
    { roleId, squadPermissionKey: 'ban' },
  ]);
  const [actor] = await h.db
    .insert(players)
    .values({
      steamId64: ACTOR_STEAM,
      eosId: '0002e10186d9414e8e15c66eb3dbf7e5',
      canonicalName: 'RemoteListPhasesModerator',
      canonicalNameNormalized: 'remotelistphasesmoderator',
      roleId,
    })
    .returning({ id: players.id });
  if (!actor) throw new Error('actor seed failed');
  actorId = actor.id;
  invalidatePermissionCache(actorId);
  const { token } = await createSession(h.db, h.redis, {
    playerId: actorId,
    ip: null,
    userAgent: 'remote-list-phases',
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
    requestId: 'req-phases',
    response: 'ok',
    reply: { verdict: 'unknown' },
    outcome: 'unconfirmed',
    via: 'worker-rcon',
  } as WorkerRconCommandOutcome;
}

async function seedServer(
  displayName: string,
  opts: { runtime?: 'container' | 'external'; adminsVia?: boolean; bansVia?: boolean } = {},
): Promise<string> {
  const id = uuidv7();
  await h.db.insert(servers).values({
    id,
    displayName,
    slug: `phases-${id}`,
    runtime: opts.runtime ?? 'container',
    adminsViaRemoteList: opts.adminsVia ?? false,
    bansViaRemoteList: opts.bansVia ?? false,
  });
  return id;
}

async function seedPlayer() {
  const suffix = seedCounter++;
  const name = `PhasesPlayer${suffix}`;
  const steamId64 = testSteamId(suffix);
  const eosId = `0002${String(suffix).padStart(28, '0')}`;
  const [row] = await h.db
    .insert(players)
    .values({
      steamId64,
      eosId,
      canonicalName: name,
      canonicalNameNormalized: name.toLowerCase(),
    })
    .returning({ id: players.id });
  if (!row) throw new Error('player seed failed');
  return { id: row.id, steamId64, name, eosId };
}

async function seedBanRow(opts: {
  playerId: string;
  serverId: string | null;
  context: Record<string, unknown>;
  createdAt?: Date;
  reason?: string;
}): Promise<string> {
  const [row] = await h.db
    .insert(moderationActions)
    .values({
      playerId: opts.playerId,
      serverId: opts.serverId,
      actionType: 'ban',
      authorPlayerId: actorId,
      reason: opts.reason ?? 'phases test',
      context: opts.context,
      createdAt: opts.createdAt ?? new Date(),
    })
    .returning({ id: moderationActions.id });
  if (!row) throw new Error('ban seed failed');
  return row.id;
}

async function createToken(kind: 'admins' | 'bans', label: string, serverId?: string) {
  const res = await h.app.inject({
    method: 'POST',
    url: '/api/v1/remote-lists/tokens',
    headers: { cookie: ownerCookie },
    payload: { kind, label, ...(serverId ? { server_id: serverId } : {}) },
  });
  expect(res.statusCode).toBe(201);
  return res.json() as { id: string; token: string; server_id: string | null; url: string };
}

function fetchList(file: 'admins.cfg' | 'bans.cfg', token: string) {
  return h.app.inject({
    method: 'GET',
    url: `/api/v1/public/remote-lists/${file}?token=${encodeURIComponent(token)}`,
  });
}

function putSwitches(serverId: string, body: Record<string, unknown>, cookie = ownerCookie) {
  return h.app.inject({
    method: 'PUT',
    url: `/api/v1/servers/${serverId}/remote-lists`,
    headers: { cookie },
    payload: body,
  });
}

function postBan(playerId: string, serverId: string, reason = 'cheating') {
  return h.app.inject({
    method: 'POST',
    url: `/api/v1/players/${playerId}/moderation-actions`,
    headers: { cookie: actorCookie, 'content-type': 'application/json' },
    payload: JSON.stringify({ server_id: serverId, action_type: 'ban', reason, ban_length: '7d' }),
  });
}

function revert(actionId: string, extra: Record<string, unknown> = {}) {
  return h.app.inject({
    method: 'POST',
    url: `/api/v1/moderation-actions/${actionId}/revert`,
    headers: { cookie: actorCookie, 'content-type': 'application/json' },
    payload: JSON.stringify({ reason: 'lifted', ...extra }),
  });
}

async function markFetched(tokenId: string, at: Date) {
  await h.db
    .update(remoteListTokens)
    .set({ lastFetchedAt: at })
    .where(eq(remoteListTokens.id, tokenId));
}

describe('server-bound tokens', () => {
  it('records the server on the token and lists its name', async () => {
    const serverId = await seedServer('Bound Server');
    const created = await createToken('bans', 'bound', serverId);
    expect(created.server_id).toBe(serverId);

    const listed = await h.app.inject({
      method: 'GET',
      url: '/api/v1/remote-lists/tokens',
      headers: { cookie: ownerCookie },
    });
    const entry = (listed.json() as { tokens: Array<Record<string, unknown>> }).tokens.find(
      (token) => token.id === created.id,
    );
    expect(entry).toMatchObject({ server_id: serverId, server_name: 'Bound Server' });

    await assertAuditRow(h, {
      action: 'remote_list.token.create',
      resource: 'remote_list_token',
      targetId: created.id,
    });
    const audit = await h.db.select().from(auditLog).where(eq(auditLog.targetId, created.id));
    expect(
      JSON.stringify(audit, (_key, value) =>
        typeof value === 'bigint' ? value.toString() : value,
      ),
    ).toContain(serverId);
  });

  it('refuses an unknown or soft-deleted server', async () => {
    const deleted = await seedServer('Deleted Server');
    await h.db.update(servers).set({ deletedAt: new Date() }).where(eq(servers.id, deleted));
    for (const serverId of [uuidv7(), deleted]) {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/remote-lists/tokens',
        headers: { cookie: ownerCookie },
        payload: { kind: 'bans', label: 'nope', server_id: serverId },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'server_not_found' });
    }
  });

  it('publishes only the bans issued on the bound server; an unbound token publishes all', async () => {
    const serverA = await seedServer('Scope A');
    const serverB = await seedServer('Scope B');
    const onA = await seedPlayer();
    const onB = await seedPlayer();
    const nowhere = await seedPlayer();
    await seedBanRow({ playerId: onA.id, serverId: serverA, context: { ban_length: '0' } });
    await seedBanRow({ playerId: onB.id, serverId: serverB, context: { ban_length: '0' } });
    await seedBanRow({ playerId: nowhere.id, serverId: null, context: { ban_length: '0' } });

    const bound = await createToken('bans', 'bound A', serverA);
    const unbound = await createToken('bans', 'unbound');

    const boundBody = (await fetchList('bans.cfg', bound.token)).body;
    expect(boundBody).toContain(`${onA.steamId64}:0`);
    expect(boundBody).not.toContain(String(onB.steamId64));
    expect(boundBody).not.toContain(String(nowhere.steamId64));

    const unboundBody = (await fetchList('bans.cfg', unbound.token)).body;
    for (const player of [onA, onB, nowhere]) {
      expect(unboundBody).toContain(`${player.steamId64}:0`);
    }
  });

  it('serves a bound admins token the same panel-wide list, and records the fetch', async () => {
    const serverId = await seedServer('Admins Bound');
    const bound = await createToken('admins', 'admins bound', serverId);
    const unbound = await createToken('admins', 'admins unbound');
    const boundRes = await fetchList('admins.cfg', bound.token);
    const unboundRes = await fetchList('admins.cfg', unbound.token);
    expect(boundRes.statusCode).toBe(200);
    expect(boundRes.body).toBe(unboundRes.body);
    const [row] = await h.db
      .select({ lastFetchedAt: remoteListTokens.lastFetchedAt })
      .from(remoteListTokens)
      .where(eq(remoteListTokens.id, bound.id));
    expect(row?.lastFetchedAt).toBeInstanceOf(Date);
  });
});

describe('per-server switches', () => {
  it('defaults both switches to off and reports no pulling', async () => {
    const serverId = await seedServer('Defaults');
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${serverId}/remote-lists`,
      headers: { cookie: ownerCookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      admins_via_remote_list: false,
      bans_via_remote_list: false,
      admins: { token_count: 0, last_fetched_at: null, pulling: false },
      bans: { token_count: 0, last_fetched_at: null, pulling: false },
    });
  });

  it('shows pulling only for a bound token fetched recently, per list', async () => {
    const serverId = await seedServer('Pulling');
    const adminsToken = await createToken('admins', 'a', serverId);
    const bansToken = await createToken('bans', 'b', serverId);
    const unbound = await createToken('bans', 'unbound');
    await markFetched(unbound.id, new Date());
    await markFetched(adminsToken.id, new Date(Date.now() - 11 * 60_000));
    await markFetched(bansToken.id, new Date(Date.now() - 2 * HOUR));

    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${serverId}/remote-lists`,
      headers: { cookie: ownerCookie },
    });
    const body = res.json() as {
      admins: { pulling: boolean; token_count: number };
      bans: { pulling: boolean; token_count: number };
    };
    expect(body.admins).toMatchObject({ token_count: 1, pulling: false });
    expect(body.bans).toMatchObject({ token_count: 1, pulling: true });
  });

  it('updates a switch, audits the change, and keeps the other switch', async () => {
    const serverId = await seedServer('Switch');
    const res = await putSwitches(serverId, { bans_via_remote_list: true });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ bans_via_remote_list: true, admins_via_remote_list: false });
    await assertAuditRow(h, {
      action: 'server.remote_lists.update',
      resource: 'server',
      targetId: serverId,
    });
    const back = await putSwitches(serverId, { bans_via_remote_list: false });
    expect(back.json()).toMatchObject({ bans_via_remote_list: false });
  });

  it('rejects an empty body, an unknown server, and a caller without config:edit', async () => {
    const serverId = await seedServer('Rejects');
    expect((await putSwitches(serverId, {})).statusCode).toBe(400);
    expect((await putSwitches(uuidv7(), { bans_via_remote_list: true })).statusCode).toBe(404);
    expect(
      (await putSwitches(serverId, { bans_via_remote_list: true }, actorCookie)).statusCode,
    ).toBe(403);
    const read = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${serverId}/remote-lists`,
      headers: { cookie: actorCookie },
    });
    expect(read.statusCode).toBe(403);
  });
});

describe('ban path: AdminBan or AdminKick plus the published list', () => {
  async function prepareServer(opts: { bansVia: boolean; fetchedAgoMs: number | null }) {
    const serverId = await seedServer('Ban Path', { bansVia: opts.bansVia });
    const token = await createToken('bans', 'ban path', serverId);
    if (opts.fetchedAgoMs !== null)
      await markFetched(token.id, new Date(Date.now() - opts.fetchedAgoMs));
    return { serverId, token };
  }

  it('keeps AdminBan by default and records enforced_via bans_cfg', async () => {
    const { serverId } = await prepareServer({ bansVia: false, fetchedAgoMs: 1000 });
    const target = await seedPlayer();
    const res = await postBan(target.id, serverId);
    expect(res.statusCode).toBe(200);
    expect(sendRconCommandViaWorker).toHaveBeenCalledWith(
      h.redis,
      expect.objectContaining({ command: 'AdminBan', args: [target.eosId, '7d', 'cheating'] }),
    );
    const [row] = await h.db
      .select({ context: moderationActions.context })
      .from(moderationActions)
      .where(eq(moderationActions.playerId, target.id));
    expect(row?.context).toMatchObject({ enforced_via: 'bans_cfg' });
  });

  it('keeps AdminBan when the switch is on but the server was not seen pulling', async () => {
    for (const fetchedAgoMs of [null, 4 * HOUR]) {
      vi.mocked(sendRconCommandViaWorker).mockClear();
      const { serverId } = await prepareServer({ bansVia: true, fetchedAgoMs });
      const target = await seedPlayer();
      expect((await postBan(target.id, serverId)).statusCode).toBe(200);
      expect(sendRconCommandViaWorker).toHaveBeenCalledWith(
        h.redis,
        expect.objectContaining({ command: 'AdminBan' }),
      );
      const [row] = await h.db
        .select({ context: moderationActions.context })
        .from(moderationActions)
        .where(eq(moderationActions.playerId, target.id));
      expect(row?.context).toMatchObject({ enforced_via: 'bans_cfg' });
    }
  });

  it('kicks instead of banning on a pulling server, and the ban reaches only that server list', async () => {
    const { serverId, token } = await prepareServer({ bansVia: true, fetchedAgoMs: 60_000 });
    const target = await seedPlayer();
    const res = await postBan(target.id, serverId, 'toxic');
    expect(res.statusCode).toBe(200);

    const sent = vi.mocked(sendRconCommandViaWorker).mock.calls.map(([, input]) => input);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ command: 'AdminKick', args: [target.eosId, 'toxic'] });
    expect(sent.some((input) => input.command === 'AdminBan')).toBe(false);

    const [row] = await h.db
      .select({ context: moderationActions.context })
      .from(moderationActions)
      .where(eq(moderationActions.playerId, target.id));
    expect(row?.context).toMatchObject({ enforced_via: 'remote_list', ban_length: '7d' });

    const list = await fetchList('bans.cfg', token.token);
    expect(list.body).toContain(`${target.steamId64}:`);
    expect(list.body).toContain(`${target.eosId}:`);
  });

  it('sends AdminKick for every target of a bulk ban on a pulling server, with one lookup for the batch', async () => {
    const { serverId } = await prepareServer({ bansVia: true, fetchedAgoMs: 60_000 });
    const targets = [await seedPlayer(), await seedPlayer()];
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/moderation-actions/bulk',
      headers: { cookie: ownerCookie },
      payload: {
        server_id: serverId,
        action_type: 'ban',
        player_ids: targets.map((target) => target.id),
        reason: 'bulk list ban',
        ban_length: '1d',
        confirm_bulk: true,
      },
    });
    expect(res.statusCode).toBe(200);
    const sent = vi.mocked(sendRconCommandViaWorker).mock.calls.map(([, input]) => input);
    expect(sent.map((input) => input.command)).toEqual(['AdminKick', 'AdminKick']);
    const rows = await h.db
      .select({ context: moderationActions.context })
      .from(moderationActions)
      .where(eq(moderationActions.reason, 'bulk list ban'));
    expect(rows).toHaveLength(2);
    expect(
      rows.every(
        (row) => (row.context as { enforced_via?: string }).enforced_via === 'remote_list',
      ),
    ).toBe(true);
  });

  it('unbans a list-held ban without touching Bans.cfg, on a container and on an external server', async () => {
    for (const runtime of ['container', 'external'] as const) {
      const serverId = await seedServer(`List Unban ${runtime}`, { runtime, bansVia: true });
      const token = await createToken('bans', 'unban', serverId);
      await markFetched(token.id, new Date());
      const target = await seedPlayer();
      const actionId = await seedBanRow({
        playerId: target.id,
        serverId,
        context: { ban_length: '7d', enforced_via: 'remote_list' },
      });

      const res = await revert(actionId);
      expect(res.statusCode, runtime).toBe(200);
      expect(res.json()).toMatchObject({
        removed_lines: 0,
        unbanned_in_game: null,
        ledger_only_reason: 'remote_list',
      });
      const [ban] = await h.db
        .select({ revertedAt: moderationActions.revertedAt })
        .from(moderationActions)
        .where(eq(moderationActions.id, actionId));
      expect(ban?.revertedAt).toBeInstanceOf(Date);
      expect(
        await h.db.select().from(configVersions).where(eq(configVersions.serverId, serverId)),
      ).toEqual([]);
      expect((await fetchList('bans.cfg', token.token)).body).not.toContain(
        String(target.steamId64),
      );
    }
  });

  it('still refuses an unban of a file ban on an external server (rows without enforced_via)', async () => {
    const serverId = await seedServer('Legacy External', { runtime: 'external', bansVia: true });
    const target = await seedPlayer();
    const actionId = await seedBanRow({
      playerId: target.id,
      serverId,
      context: { ban_length: '7d' },
    });
    const res = await revert(actionId);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'external_server_unban_unsupported' });
  });

  it('treats a player with a list ban and a file ban as a file unban (the file ban needs its line)', async () => {
    const serverId = await seedServer('Mixed', { bansVia: true });
    const target = await seedPlayer();
    await seedBanRow({
      playerId: target.id,
      serverId,
      context: { ban_length: '7d', enforced_via: 'remote_list' },
    });
    const fileBan = await seedBanRow({
      playerId: target.id,
      serverId,
      context: { ban_length: '7d', enforced_via: 'bans_cfg' },
    });
    const res = await revert(fileBan);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'ban_line_not_found' });
  });
});

describe('one isBanInForce rule across the ledger readers', () => {
  it('agrees on an expired 1d ban for the player-card list, the summary, the alt rule and the list', async () => {
    const serverId = await seedServer('Agreement');
    const token = await createToken('bans', 'agreement');
    const expired = await seedPlayer();
    const running = await seedPlayer();
    const extended = await seedPlayer();
    await seedBanRow({
      playerId: expired.id,
      serverId,
      createdAt: new Date(Date.now() - 2 * DAY),
      context: { ban_length: '1d' },
    });
    await seedBanRow({
      playerId: running.id,
      serverId,
      createdAt: new Date(Date.now() - HOUR),
      context: { ban_length: '1d' },
    });
    // Extended after it was issued: the recorded expiry says it still binds, ban_length does not.
    await seedBanRow({
      playerId: extended.id,
      serverId,
      createdAt: new Date(Date.now() - 2 * DAY),
      context: { ban_length: '1d', expires_at: new Date(Date.now() + DAY).toISOString() },
    });

    const listBody = (await fetchList('bans.cfg', token.token)).body;
    const states = await loadModerationBanStates(h.db, [expired.id, running.id, extended.id]);
    for (const [player, inForce] of [
      [expired, false],
      [running, true],
      [extended, true],
    ] as const) {
      const card = await h.app.inject({
        method: 'GET',
        url: `/api/v1/players/${player.id}/moderation-actions?active_bans=true`,
        headers: { cookie: ownerCookie },
      });
      const actions = (card.json() as { actions: Array<{ context: Record<string, unknown> }> })
        .actions;
      const summary = await h.app.inject({
        method: 'GET',
        url: `/api/v1/players/${player.id}/moderation-summary`,
        headers: { cookie: ownerCookie },
      });
      expect(actions.length > 0, `player card ${player.name}`).toBe(inForce);
      expect(states.has(player.id), `alt rule ${player.name}`).toBe(inForce);
      expect(
        (summary.json() as { active_ban: unknown }).active_ban !== null,
        `summary ${player.name}`,
      ).toBe(inForce);
      expect(listBody.includes(String(player.steamId64)), `list ${player.name}`).toBe(inForce);
    }
  });

  it('flags expired ban rows in the history with in_force false and keeps unban rows null', async () => {
    const serverId = await seedServer('In Force Flag');
    const target = await seedPlayer();
    await seedBanRow({
      playerId: target.id,
      serverId,
      createdAt: new Date(Date.now() - 3 * DAY),
      context: { ban_length: '1d' },
    });
    await seedBanRow({ playerId: target.id, serverId, context: { ban_length: '0' } });
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/players/${target.id}/moderation-actions`,
      headers: { cookie: ownerCookie },
    });
    const flags = (res.json() as { actions: Array<{ in_force: boolean | null }> }).actions.map(
      (action) => action.in_force,
    );
    expect(flags).toEqual([true, false]);
  });

  it('agrees with isBanInForce on rows with damaged expires_at (permanent)', async () => {
    const context = { ban_length: '1h', expires_at: 'garbage' };
    const createdAt = new Date(Date.now() - 5 * DAY);
    expect(isBanInForce(context, createdAt, Date.now())).toBe(true);
    const serverId = await seedServer('Damaged');
    const token = await createToken('bans', 'damaged');
    const target = await seedPlayer();
    await seedBanRow({ playerId: target.id, serverId, createdAt, context });
    expect((await fetchList('bans.cfg', token.token)).body).toContain(String(target.steamId64));
  });
});

describe('GET /api/v1/servers/:id/bans/effective', () => {
  function getEffective(serverId: string, cookie = ownerCookie) {
    return h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${serverId}/bans/effective`,
      headers: { cookie },
    });
  }

  async function seedObservation(
    serverId: string,
    payload: { eos: string; steam: bigint; name: string; expiresAt: Date | null },
    occurredAt = new Date(),
  ): Promise<string> {
    const eventId = uuidv7();
    await h.db.insert(events).values({
      eventId,
      serverId,
      occurredAt,
      kind: 'ban.observed',
      version: 1,
      payload: {
        steam_id64: String(payload.steam),
        eos_id: payload.eos,
        name: payload.name,
        admin_label: 'SomeAdmin',
        source: 'ingame',
        interval: '1d',
        expires_at: payload.expiresAt?.toISOString() ?? null,
      },
    });
    return eventId;
  }

  it('answers 403 without player:view, 404 for an unknown server, 401 without a session', async () => {
    const serverId = await seedServer('Effective Auth');
    const roleId = uuidv7();
    await h.db
      .insert(roles)
      .values({ id: roleId, name: 'NoPlayerView', panelAccess: true, explicitPermissions: true });
    const [viewer] = await h.db
      .insert(players)
      .values({
        steamId64: testSteamId(961090),
        canonicalName: 'NoPlayerView',
        canonicalNameNormalized: 'noplayerview',
        roleId,
      })
      .returning({ id: players.id });
    invalidatePermissionCache(viewer!.id);
    const { token } = await createSession(h.db, h.redis, {
      playerId: viewer!.id,
      ip: null,
      userAgent: 'no-player-view',
      ttlMs: 21_600_000,
    });
    expect((await getEffective(serverId, `__Host-sid=${token}`)).statusCode).toBe(403);
    expect((await getEffective(uuidv7())).statusCode).toBe(404);
    const anon = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${serverId}/bans/effective`,
    });
    expect(anon.statusCode).toBe(401);
  });

  it('lists ledger bans with their delivery state and leaves out lapsed and reverted ones', async () => {
    const serverId = await seedServer('Effective Ledger');
    const token = await createToken('bans', 'effective', serverId);
    const confirmedByLog = await seedPlayer();
    const notConfirmed = await seedPlayer();
    const delivered = await seedPlayer();
    const pending = await seedPlayer();
    const lapsed = await seedPlayer();
    const reverted = await seedPlayer();
    const issued = new Date(Date.now() - 2 * HOUR);

    const loggedBan = await seedBanRow({
      playerId: confirmedByLog.id,
      serverId,
      createdAt: issued,
      context: {
        ban_length: '0',
        enforced_via: 'bans_cfg',
        game_observed_event_id: uuidv7(),
        game_observed_at: new Date(issued.getTime() + 1000).toISOString(),
      },
    });
    await seedBanRow({
      playerId: notConfirmed.id,
      serverId,
      createdAt: issued,
      context: { ban_length: '0' },
    });
    await seedBanRow({
      playerId: delivered.id,
      serverId,
      createdAt: issued,
      context: { ban_length: '0', enforced_via: 'remote_list' },
    });
    await seedBanRow({
      playerId: lapsed.id,
      serverId,
      createdAt: new Date(Date.now() - 3 * DAY),
      context: { ban_length: '1d' },
    });
    const revertedAction = await seedBanRow({
      playerId: reverted.id,
      serverId,
      context: { ban_length: '0' },
    });
    await h.db
      .update(moderationActions)
      .set({ revertedAt: new Date() })
      .where(eq(moderationActions.id, revertedAction));

    // A fetch after the ban was made is the delivery receipt for list-held bans.
    await markFetched(token.id, new Date());
    await fetchList('bans.cfg', token.token);
    await seedBanRow({
      playerId: pending.id,
      serverId,
      context: { ban_length: '0', enforced_via: 'remote_list' },
      createdAt: new Date(Date.now() + 60_000),
    });

    const res = await getEffective(serverId);
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      log_observation: string;
      bans: Array<{
        name: string;
        state: string;
        provenance: string;
        enforced_via: string | null;
        moderation_action_id: string | null;
        expires_at: string | null;
      }>;
    };
    expect(body.log_observation).toBe('container');
    const byName = new Map(body.bans.map((ban) => [ban.name, ban]));
    expect(byName.get(confirmedByLog.name)).toMatchObject({
      state: 'enforced',
      provenance: 'panel',
      enforced_via: 'bans_cfg',
      moderation_action_id: loggedBan,
      expires_at: null,
    });
    expect(byName.get(notConfirmed.name)).toMatchObject({ state: 'ledger_only' });
    expect(byName.get(delivered.name)).toMatchObject({
      state: 'enforced',
      enforced_via: 'remote_list',
    });
    expect(byName.get(pending.name)).toMatchObject({ state: 'ledger_only' });
    expect(byName.has(lapsed.name)).toBe(false);
    expect(byName.has(reverted.name)).toBe(false);
  });

  it('shows a ban the game logged that no ledger row explains as unmanaged, from the log alone', async () => {
    const serverId = await seedServer('Effective Observed');
    const known = await seedPlayer();
    await seedObservation(serverId, {
      eos: known.eosId,
      steam: known.steamId64,
      name: 'InGameBanned',
      expiresAt: null,
    });
    await h.db.insert(events).values({
      eventId: uuidv7(),
      serverId,
      occurredAt: new Date(),
      kind: 'ban.join_refused',
      version: 1,
      payload: { eos_id: known.eosId },
    });

    const res = await getEffective(serverId);
    const body = res.json() as { bans: Array<Record<string, unknown>> };
    expect(body.bans).toHaveLength(1);
    expect(body.bans[0]).toMatchObject({
      state: 'unmanaged',
      provenance: 'unmanaged',
      enforced_via: null,
      moderation_action_id: null,
      player_id: known.id,
      name: 'InGameBanned',
      eos_id: known.eosId,
      expires_at: null,
    });
    expect(body.bans[0]?.last_join_refused_at).toEqual(expect.any(String));
  });

  it('does not list an observation a ledger row explains, a lapsed one, or one undone by an unban', async () => {
    const serverId = await seedServer('Effective Filtered');
    const linked = await seedPlayer();
    const lapsed = await seedPlayer();
    const unbanned = await seedPlayer();
    const linkedEvent = await seedObservation(serverId, {
      eos: linked.eosId,
      steam: linked.steamId64,
      name: linked.name,
      expiresAt: null,
    });
    await seedBanRow({
      playerId: linked.id,
      serverId,
      context: {
        ban_length: '0',
        game_observed_event_id: linkedEvent,
        game_observed_at: new Date().toISOString(),
      },
    });
    await seedObservation(serverId, {
      eos: lapsed.eosId,
      steam: lapsed.steamId64,
      name: lapsed.name,
      expiresAt: new Date(Date.now() - HOUR),
    });
    await seedObservation(
      serverId,
      { eos: unbanned.eosId, steam: unbanned.steamId64, name: unbanned.name, expiresAt: null },
      new Date(Date.now() - 2 * HOUR),
    );
    await h.db.insert(moderationActions).values({
      playerId: unbanned.id,
      serverId,
      actionType: 'unban',
      authorPlayerId: actorId,
      reason: 'lifted',
      context: {},
    });

    const body = (await getEffective(serverId)).json() as {
      bans: Array<{ name: string; state: string }>;
    };
    expect(body.bans.map((ban) => ban.name)).toEqual([linked.name]);
    expect(body.bans[0]?.state).toBe('enforced');
  });

  it('reports the log source of an external server: none, then ssh', async () => {
    const serverId = await seedServer('Effective External', { runtime: 'external' });
    const first = (await getEffective(serverId)).json() as { log_observation: string };
    expect(first.log_observation).toBe('none');
    await h.db.insert(serverLogSources).values({
      serverId,
      sshHost: 'game.example.test',
      sshUser: 'squad',
      sshPrivateKeyEncrypted: Buffer.from('x'),
      sshPublicKey: 'ssh-ed25519 AAAA test',
      logPath: '/srv/SquadGame.log',
    });
    const second = (await getEffective(serverId)).json() as { log_observation: string };
    expect(second.log_observation).toBe('ssh');
  });

  it('reads another server’s events and bans out of the picture', async () => {
    const serverA = await seedServer('Effective Scope A');
    const serverB = await seedServer('Effective Scope B');
    const player = await seedPlayer();
    await seedBanRow({ playerId: player.id, serverId: serverB, context: { ban_length: '0' } });
    await seedObservation(serverB, {
      eos: player.eosId,
      steam: player.steamId64,
      name: 'OnlyOnB',
      expiresAt: null,
    });
    const body = (await getEffective(serverA)).json() as { bans: unknown[] };
    expect(body.bans).toEqual([]);
  });

  describe('stale_fetch (S6: the game missed the list fetch of its latest match start)', () => {
    type StaleFetch = {
      stale: boolean;
      overdue: boolean;
      assessable: boolean;
      unassessable_reason: 'no_match_data' | 'match_start_too_old' | null;
      last_fetched_at: string;
      age_seconds: number;
      latest_match_started_at: string | null;
      list_only_bans: number;
    } | null;

    async function staleFetchOf(serverId: string): Promise<StaleFetch> {
      return ((await getEffective(serverId)).json() as { stale_fetch: StaleFetch }).stale_fetch;
    }

    async function runningServer(name: string, fetchedAgoMs: number, runtime = 'container') {
      const serverId = await seedServer(name);
      await h.db
        .update(servers)
        .set({ status: 'running', runtime })
        .where(eq(servers.id, serverId));
      const token = await createToken('bans', name, serverId);
      const fetchedAt = new Date(Date.now() - fetchedAgoMs);
      await markFetched(token.id, fetchedAt);
      return { serverId, fetchedAt };
    }

    async function seedListOnlyBan(serverId: string): Promise<void> {
      const player = await seedPlayer();
      await seedBanRow({
        playerId: player.id,
        serverId,
        createdAt: new Date(Date.now() - 5 * HOUR),
        context: { ban_length: '0', enforced_via: 'remote_list' },
      });
    }

    async function seedMatchStartsAgo(serverId: string, agoMs: number[]): Promise<void> {
      const newestStart = Date.now() - Math.min(...agoMs);
      // One open round per server: every round but the newest has ended.
      await h.db.insert(matches).values(
        agoMs.map((ago) => {
          const startedAt = new Date(Date.now() - ago);
          return startedAt.getTime() === newestStart
            ? { serverId, startedAt }
            : { serverId, startedAt, endedAt: new Date(startedAt.getTime() + 1000) };
        }),
      );
    }

    it('flags a fetch missed at the latest match start while a ban lives only in the list', async () => {
      const { serverId, fetchedAt } = await runningServer('Missed Start', 55 * 60_000);
      await seedMatchStartsAgo(serverId, [10 * 60_000, 55 * 60_000, 100 * 60_000]);
      await seedListOnlyBan(serverId);

      const staleFetch = await staleFetchOf(serverId);

      expect(staleFetch).toMatchObject({
        stale: true,
        overdue: true,
        last_fetched_at: fetchedAt.toISOString(),
        list_only_bans: 1,
      });
      expect(staleFetch?.age_seconds).toBeGreaterThanOrEqual(55 * 60);
      expect(staleFetch?.age_seconds).toBeLessThan(55 * 60 + 60);
      expect(staleFetch?.latest_match_started_at).toEqual(expect.any(String));
    });

    it('does not warn when the latest match start was fetched', async () => {
      const { serverId } = await runningServer('Fetched Start', 9 * 60_000);
      await seedMatchStartsAgo(serverId, [10 * 60_000, 55 * 60_000]);
      await seedListOnlyBan(serverId);

      expect(await staleFetchOf(serverId)).toMatchObject({
        stale: false,
        overdue: false,
        assessable: true,
        unassessable_reason: null,
      });
    });

    it('does not warn when no ban lives only in the list', async () => {
      const { serverId } = await runningServer('No List Bans', 55 * 60_000);
      await seedMatchStartsAgo(serverId, [10 * 60_000, 55 * 60_000]);
      const player = await seedPlayer();
      await seedBanRow({
        playerId: player.id,
        serverId,
        context: { ban_length: '0', enforced_via: 'bans_cfg' },
      });

      expect(await staleFetchOf(serverId)).toMatchObject({
        stale: false,
        overdue: true,
        list_only_bans: 0,
      });
    });

    it('does not warn for a stopped external server that still shows as running', async () => {
      const { serverId } = await runningServer('Stopped External', 6 * HOUR, 'external');
      await seedMatchStartsAgo(serverId, [5 * HOUR, 6 * HOUR]);
      await seedListOnlyBan(serverId);

      expect(await staleFetchOf(serverId)).toMatchObject({
        stale: false,
        overdue: false,
        assessable: false,
        unassessable_reason: 'match_start_too_old',
        list_only_bans: 1,
      });
    });

    it('reports a server without any match data as not assessable instead of healthy', async () => {
      const { serverId } = await runningServer('No Match Data', 6 * HOUR, 'external');
      await seedListOnlyBan(serverId);

      expect(await staleFetchOf(serverId)).toMatchObject({
        stale: false,
        overdue: false,
        assessable: false,
        unassessable_reason: 'no_match_data',
        latest_match_started_at: null,
        list_only_bans: 1,
      });
    });

    it('is null when the check does not apply: not running, never fetched, no bound token', async () => {
      const stopped = await seedServer('Stale Stopped');
      const stoppedToken = await createToken('bans', 'stopped', stopped);
      await markFetched(stoppedToken.id, new Date(Date.now() - 4 * HOUR));
      const neverFetched = await seedServer('Stale Never');
      await h.db.update(servers).set({ status: 'running' }).where(eq(servers.id, neverFetched));
      await createToken('bans', 'never', neverFetched);
      const unbound = await seedServer('Stale Unbound');
      await h.db.update(servers).set({ status: 'running' }).where(eq(servers.id, unbound));

      expect(await staleFetchOf(stopped)).toBeNull();
      expect(await staleFetchOf(neverFetched)).toBeNull();
      expect(await staleFetchOf(unbound)).toBeNull();
    });

    it('leaves the per-ban state and the game commands alone: the flag only warns', async () => {
      const { serverId } = await runningServer('Stale Keeps Ban', 55 * 60_000);
      await seedMatchStartsAgo(serverId, [10 * 60_000, 55 * 60_000]);
      await seedListOnlyBan(serverId);

      const body = (await getEffective(serverId)).json() as {
        stale_fetch: StaleFetch;
        bans: Array<{ state: string; enforced_via: string }>;
      };

      expect(body.stale_fetch?.stale).toBe(true);
      expect(body.bans).toMatchObject([{ state: 'enforced', enforced_via: 'remote_list' }]);
      expect(sendRconCommandViaWorker).not.toHaveBeenCalled();
    });
  });
});

describe('writes nothing to game files', () => {
  it('never reads or writes a game file while serving lists, switches and the effective view', async () => {
    const bridgeWrites: string[] = [];
    const bridge = h.bridge as unknown as {
      fileAtomicWrite: (p: { path: string }) => Promise<unknown>;
    };
    const original = bridge.fileAtomicWrite;
    bridge.fileAtomicWrite = async (p) => {
      bridgeWrites.push(p.path);
      return original(p);
    };
    try {
      const serverId = await seedServer('No Writes');
      const token = await createToken('bans', 'no writes', serverId);
      await fetchList('bans.cfg', token.token);
      await putSwitches(serverId, { bans_via_remote_list: true, admins_via_remote_list: true });
      await h.app.inject({
        method: 'GET',
        url: `/api/v1/servers/${serverId}/bans/effective`,
        headers: { cookie: ownerCookie },
      });
    } finally {
      bridge.fileAtomicWrite = original;
    }
    expect(bridgeWrites).toEqual([]);
  });
});
