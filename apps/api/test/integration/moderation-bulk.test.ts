import {
  banlistPublicationSettings,
  bannedIpRules,
  bannedNameRules,
  events,
  moderationActions,
  players,
  roleSquadPermissions,
  roles,
  servers,
} from '@squad/db/schema';
import { and, eq, inArray, like } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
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

import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import type { WorkerRconCommandOutcome } from '../../src/lib/rcon-worker-command.js';
import { sendRconCommandViaWorker } from '../../src/lib/rcon-worker-command.js';

const OWNER_STEAM = testSteamId(986000);
const KICKER_STEAM = testSteamId(986001);
const NO_PANEL_STEAM = testSteamId(986002);
const TARGET_STEAM_BASE = 986100;

const URL = '/api/v1/moderation-actions/bulk';

let h: IntegrationHarness;
let serverId: string;
/** Five roster-online targets, in seed order. */
let targetIds: string[];
/** The targets' EOS ids, in the same order as `targetIds`. */
let targetEosIds: string[];
/**
 * Bumped before every case so each seeds its own targets. The file shares one
 * database, and the ledger, audit and event assertions are scoped to target
 * and server ids, so no case may reuse another's.
 */
let targetRound = 0;

function okOutcome(overrides: Partial<WorkerRconCommandOutcome> = {}): WorkerRconCommandOutcome {
  return {
    attempted: true,
    ok: true,
    requestId: 'req-bulk-test',
    response: 'ok',
    reply: { verdict: 'unknown' },
    outcome: 'unconfirmed',
    via: 'worker-rcon',
    ...overrides,
  } as WorkerRconCommandOutcome;
}

function rejectedOutcome(): WorkerRconCommandOutcome {
  return {
    attempted: true,
    ok: false,
    requestId: 'req-bulk-test',
    reason: 'worker_rejected',
    stage: 'not_sent',
    detail: 'server said no',
    via: 'worker-rcon',
  };
}

async function seedTarget(
  index: number,
): Promise<{ id: string; eosId: string; steamId64: bigint }> {
  const name = `BulkTarget${index}`;
  const eosId = `eos-bulk-${targetRound}-${index}`;
  const steamId64 = testSteamId(TARGET_STEAM_BASE + targetRound * 100 + index);
  const [row] = await h.db
    .insert(players)
    .values({
      steamId64,
      canonicalName: name,
      canonicalNameNormalized: name.toLowerCase(),
      eosId,
    })
    .returning({ id: players.id });
  if (!row) throw new Error(`failed to seed target ${index}`);
  return { id: row.id, eosId, steamId64 };
}

/** Seeds this case's server and `count` roster-online targets on it. */
async function seedScenario(count: number): Promise<void> {
  targetRound += 1;
  serverId = await seedServer();
  const seeded = [];
  for (let index = 0; index < count; index++) seeded.push(await seedTarget(index));
  targetIds = seeded.map((entry) => entry.id);
  targetEosIds = seeded.map((entry) => entry.eosId);
  await seedRoster(seeded);
}

async function seedServer(): Promise<string> {
  const id = uuidv7();
  await h.db.insert(servers).values({ id, displayName: 'Bulk Server', slug: `bulk-${id}` });
  return id;
}

/** Publishes a stored RCON roster so the route's warn/kick online check passes. */
async function seedRoster(entries: Array<{ eosId: string; steamId64: bigint }>): Promise<void> {
  await h.redis.set(
    `rcon:roster:${serverId}`,
    JSON.stringify({
      server_id: serverId,
      polled_at: new Date().toISOString(),
      players: entries.map((entry, index) => ({
        rcon_id: index,
        eos_id: entry.eosId,
        steam_id64: entry.steamId64.toString(),
        name: `BulkTarget${index}`,
        team_id: 1,
        squad_id: 1,
        is_leader: false,
        role: null,
        first_seen_at: new Date().toISOString(),
      })),
    }),
  );
}

/** Seeds a panel-access role carrying exactly `squadPermissionKeys` and a player in it. */
async function seedActorWithSquadPermissions(opts: {
  steamId64: bigint;
  panelAccess: boolean;
  squadPermissionKeys: string[];
}): Promise<string> {
  const roleId = uuidv7();
  await h.db.transaction(async (tx) => {
    await tx.insert(roles).values({
      id: roleId,
      name: `BulkTest-${roleId}`,
      color: 'blue',
      isSystemRole: false,
      panelAccess: opts.panelAccess,
    });
    for (const key of opts.squadPermissionKeys) {
      await tx.insert(roleSquadPermissions).values({ roleId, squadPermissionKey: key });
    }
  });
  const stub = `Bulk${String(opts.steamId64).slice(-6)}`;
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
  if (!row) throw new Error('failed to seed actor');
  return row.id;
}

async function loginAsPlayerId(playerIdValue: string): Promise<string> {
  invalidatePermissionCache(playerIdValue);
  const { token } = await createSession(h.db, h.redis, {
    playerId: playerIdValue,
    ip: null,
    userAgent: 'moderation-bulk-test',
    ttlMs: 21_600_000,
  });
  return `__Host-sid=${token}`;
}

interface BulkResultRow {
  player_id: string;
  status: 'applied' | 'failed';
  moderation_action_id?: string;
  error?: string;
  detail?: string;
}

interface BulkResponse {
  bulk_group: string;
  action_type: string;
  server_id: string;
  requested: number;
  applied: number;
  failed: number;
  results: BulkResultRow[];
}

async function ledgerRows(playerIds: string[]) {
  return h.db
    .select({
      id: moderationActions.id,
      playerId: moderationActions.playerId,
      actionType: moderationActions.actionType,
      authorPlayerId: moderationActions.authorPlayerId,
      reason: moderationActions.reason,
      context: moderationActions.context,
    })
    .from(moderationActions)
    .where(inArray(moderationActions.playerId, playerIds));
}

beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: OWNER_STEAM },
    bridge: makeFakeBridge(),
  });
});

afterAll(async () => {
  await h?.cleanup();
});

describeIfDb('POST /api/v1/moderation-actions/bulk', () => {
  beforeEach(async () => {
    vi.mocked(sendRconCommandViaWorker).mockReset();
    vi.mocked(sendRconCommandViaWorker).mockResolvedValue(okOutcome());
    await seedScenario(5);
  });

  afterEach(() => {
    invalidateAllPermissionCaches();
  });

  it('bans every target and writes one ledger row per target under a shared bulk_group', async () => {
    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: {
        server_id: serverId,
        action_type: 'ban',
        player_ids: targetIds,
        reason: 'Массовый бан читеров',
        ban_length: '7d',
        confirm_bulk: true,
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as BulkResponse;
    expect(body.requested).toBe(5);
    expect(body.applied).toBe(5);
    expect(body.failed).toBe(0);
    expect(body.results.every((row) => row.status === 'applied')).toBe(true);
    expect(body.bulk_group).toMatch(/^[0-9a-f-]{36}$/);

    const rows = await ledgerRows(targetIds);
    expect(rows).toHaveLength(5);
    const groups = new Set(
      rows.map((row) => (row.context as { bulk_group?: string }).bulk_group ?? ''),
    );
    expect(groups).toEqual(new Set([body.bulk_group]));
    expect(rows.every((row) => row.actionType === 'ban')).toBe(true);
    expect(rows.every((row) => row.authorPlayerId === h.seed.ownerPlayerId)).toBe(true);
    expect(rows.every((row) => row.reason === 'Массовый бан читеров')).toBe(true);
    const contexts = rows.map((row) => row.context as { ban_length?: string; bulk_size?: number });
    expect(contexts.every((ctx) => ctx.ban_length === '7d')).toBe(true);
    expect(contexts.every((ctx) => ctx.bulk_size === 5)).toBe(true);
    // The game's reply is no known rejection and no verified success text: every row says so.
    expect(rows.map((row) => row.context)).toEqual(
      Array(5).fill(
        expect.objectContaining({ reply_verdict: 'unknown', reply_outcome: 'unconfirmed' }),
      ),
    );
  });

  it('sends exactly one AdminBan RCON command per target with the ban length and reason', async () => {
    const cookie = await loginAsOwner(h);
    await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: {
        server_id: serverId,
        action_type: 'ban',
        player_ids: targetIds,
        reason: 'Cheating',
        ban_length: '7d',
        confirm_bulk: true,
      },
    });

    const calls = vi.mocked(sendRconCommandViaWorker).mock.calls;
    expect(calls).toHaveLength(5);
    for (const [, opts] of calls) {
      expect(opts.serverId).toBe(serverId);
      expect(opts.command).toBe('AdminBan');
      expect(opts.args?.slice(1)).toEqual(['7d', 'Cheating']);
    }
    expect(targetEosIds).toHaveLength(5);
    expect(new Set(calls.map(([, opts]) => opts.args?.[0]))).toEqual(new Set(targetEosIds));
  });

  it('works several targets at once, never more than the lane limit, and keeps the response in request order', async () => {
    await seedScenario(10);
    const cookie = await loginAsOwner(h);
    let inFlight = 0;
    let maxInFlight = 0;
    vi.mocked(sendRconCommandViaWorker).mockImplementation(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 30));
      inFlight -= 1;
      return okOutcome();
    });

    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: {
        server_id: serverId,
        action_type: 'ban',
        player_ids: targetIds,
        reason: 'Concurrent run',
        ban_length: '1d',
        confirm_bulk: true,
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as BulkResponse;
    expect(body.applied).toBe(10);
    expect(body.results.map((row) => row.player_id)).toEqual(targetIds);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(await ledgerRows(targetIds)).toHaveLength(10);
  });

  it('keeps going after a mid-loop RCON failure and leaves no applied target without a ledger row', async () => {
    const cookie = await loginAsOwner(h);
    // Targets run in overlapping lanes, so the failing one is picked by its
    // EOS id, not by the position of the call.
    vi.mocked(sendRconCommandViaWorker).mockImplementation(async (_redis, opts) =>
      opts.args?.[0] === targetEosIds[2] ? rejectedOutcome() : okOutcome(),
    );

    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: {
        server_id: serverId,
        action_type: 'ban',
        player_ids: targetIds,
        reason: 'Partial failure run',
        ban_length: '1d',
        confirm_bulk: true,
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as BulkResponse;
    expect(body.applied).toBe(4);
    expect(body.failed).toBe(1);
    expect(body.results).toHaveLength(5);
    expect(body.results[2]).toMatchObject({
      player_id: targetIds[2],
      status: 'failed',
      error: 'rcon_failed',
      detail: 'worker_rejected',
    });
    // Every target was attempted — the loop did not abort at the failure.
    expect(vi.mocked(sendRconCommandViaWorker).mock.calls).toHaveLength(5);

    const rows = await ledgerRows(targetIds);
    expect(rows).toHaveLength(4);
    const ledgered = new Set(rows.map((row) => row.playerId));
    // Targets 1-2 already enforced before the failure keep their ledger rows.
    expect(ledgered.has(targetIds[0] as string)).toBe(true);
    expect(ledgered.has(targetIds[1] as string)).toBe(true);
    expect(ledgered.has(targetIds[2] as string)).toBe(false);
    // Targets 4-5 after the failure were still processed.
    expect(ledgered.has(targetIds[3] as string)).toBe(true);
    expect(ledgered.has(targetIds[4] as string)).toBe(true);
  });

  it('records a thrown per-target error as internal_error and still processes the rest and the summary audit (#70)', async () => {
    const cookie = await loginAsOwner(h);
    vi.mocked(sendRconCommandViaWorker).mockImplementation(async (_redis, opts) => {
      if (opts.args?.[0] === targetEosIds[1]) throw new Error('redis unavailable');
      return okOutcome();
    });

    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: {
        server_id: serverId,
        action_type: 'ban',
        player_ids: targetIds,
        reason: 'Thrown failure run',
        ban_length: '1d',
        confirm_bulk: true,
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as BulkResponse;
    expect(body.applied).toBe(4);
    expect(body.results[1]).toMatchObject({
      player_id: targetIds[1],
      status: 'failed',
      error: 'internal_error',
    });
    expect(vi.mocked(sendRconCommandViaWorker).mock.calls).toHaveLength(5);
    const summary = await assertAuditRow(h, {
      action: 'moderation.bulk_action',
      resource: 'server',
      targetId: serverId,
    });
    expect(summary.afterSnapshot).toMatchObject({
      reason: 'Thrown failure run',
      applied: 4,
      failed: 1,
    });
  });

  it('marks an offline target as target_offline for kick without touching RCON or the ledger', async () => {
    const cookie = await loginAsOwner(h);
    const offline = await seedTarget(90);

    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: {
        server_id: serverId,
        action_type: 'kick',
        player_ids: [targetIds[0], offline.id],
        reason: 'Kick run',
        confirm_bulk: true,
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as BulkResponse;
    expect(body.applied).toBe(1);
    expect(body.failed).toBe(1);
    expect(body.results[1]).toMatchObject({ player_id: offline.id, error: 'target_offline' });
    expect(vi.mocked(sendRconCommandViaWorker).mock.calls).toHaveLength(1);
    expect(await ledgerRows([offline.id])).toHaveLength(0);
  });

  it('reports player_not_found per target instead of failing the whole request', async () => {
    const cookie = await loginAsOwner(h);
    const ghost = uuidv7();

    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: {
        server_id: serverId,
        action_type: 'ban',
        player_ids: [targetIds[0], ghost],
        reason: 'Ghost run',
        ban_length: '1d',
        confirm_bulk: true,
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as BulkResponse;
    expect(body.applied).toBe(1);
    expect(body.results[1]).toMatchObject({ player_id: ghost, error: 'player_not_found' });
  });

  it('rejects a body without confirm_bulk and a body with confirm_bulk false', async () => {
    const cookie = await loginAsOwner(h);
    const base = {
      server_id: serverId,
      action_type: 'kick',
      player_ids: [targetIds[0]],
      reason: 'No confirm',
    };

    const missing = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: base,
    });
    expect(missing.statusCode).toBe(400);

    const falsy = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: { ...base, confirm_bulk: false },
    });
    expect(falsy.statusCode).toBe(400);
    expect(vi.mocked(sendRconCommandViaWorker).mock.calls).toHaveLength(0);
  });

  it('rejects a zero ban_length with a unit instead of issuing permanent bans', async () => {
    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: {
        server_id: serverId,
        action_type: 'ban',
        player_ids: [targetIds[0]],
        reason: 'Zero custom length',
        ban_length: '0d',
        confirm_bulk: true,
      },
    });
    expect(res.statusCode).toBe(400);
    expect(vi.mocked(sendRconCommandViaWorker).mock.calls).toHaveLength(0);
  });

  it('rejects more than 50 player_ids', async () => {
    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: {
        server_id: serverId,
        action_type: 'kick',
        player_ids: Array.from({ length: 51 }, () => uuidv7()),
        reason: 'Too many',
        confirm_bulk: true,
      },
    });
    expect(res.statusCode).toBe(400);
  });

  it('deduplicates repeated player_ids into a single enforcement per player', async () => {
    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: {
        server_id: serverId,
        action_type: 'ban',
        player_ids: [targetIds[0], targetIds[1], targetIds[0], targetIds[1], targetIds[0]],
        reason: 'Duplicate run',
        ban_length: '1d',
        confirm_bulk: true,
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as BulkResponse;
    expect(body.requested).toBe(2);
    expect(body.applied).toBe(2);
    expect(body.results).toHaveLength(2);
    expect(vi.mocked(sendRconCommandViaWorker).mock.calls).toHaveLength(2);
    expect(await ledgerRows([targetIds[0] as string, targetIds[1] as string])).toHaveLength(2);
  });

  it('returns 404 for an unknown server', async () => {
    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: {
        server_id: uuidv7(),
        action_type: 'kick',
        player_ids: [targetIds[0]],
        reason: 'Nowhere',
        confirm_bulk: true,
      },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: 'server_not_found' });
  });

  it('writes one audit row per attempted target plus a summary row naming every target', async () => {
    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: {
        server_id: serverId,
        action_type: 'ban',
        player_ids: targetIds,
        reason: 'Audited run',
        ban_length: '2d',
        confirm_bulk: true,
      },
    });
    const body = res.json() as BulkResponse;

    for (const playerId of targetIds) {
      const row = await assertAuditRow(h, {
        action: 'moderation.bulk_action',
        resource: 'player',
        targetId: playerId,
      });
      expect(row.actorPlayerId).toBe(h.seed.ownerPlayerId);
      expect(row.afterSnapshot).toMatchObject({ action_type: 'ban', status: 'applied' });
      expect(row.context).toMatchObject({ bulk_group: body.bulk_group, bulk_size: 5 });
    }

    const summary = await assertAuditRow(h, {
      action: 'moderation.bulk_action',
      resource: 'server',
      targetId: serverId,
    });
    expect(summary.actorPlayerId).toBe(h.seed.ownerPlayerId);
    expect(summary.afterSnapshot).toMatchObject({
      action_type: 'ban',
      reason: 'Audited run',
      applied: 5,
      failed: 0,
    });
    expect((summary.afterSnapshot as { player_ids: string[] }).player_ids.sort()).toEqual(
      [...targetIds].sort(),
    );
    expect(summary.context).toMatchObject({ bulk_group: body.bulk_group });
  });

  it('records the verdict and outcome of the game reply in each target audit row (#182)', async () => {
    const cookie = await loginAsOwner(h);
    // The game rejects the third target; the other four get an answer that is no known rejection.
    vi.mocked(sendRconCommandViaWorker).mockImplementation(async (_redis, opts) =>
      opts.args?.[0] === targetEosIds[2]
        ? ({
            attempted: true,
            ok: false,
            requestId: 'req-bulk-rejected',
            reason: 'game_rejected',
            code: 'player_not_found',
            detail: 'Could not find player x',
            via: 'worker-rcon',
          } as WorkerRconCommandOutcome)
        : okOutcome(),
    );

    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: {
        server_id: serverId,
        action_type: 'ban',
        player_ids: targetIds,
        reason: 'Verdict run',
        ban_length: '2d',
        confirm_bulk: true,
      },
    });
    expect(res.statusCode).toBe(200);

    for (const [index, playerId] of targetIds.entries()) {
      const row = await assertAuditRow(h, {
        action: 'moderation.bulk_action',
        resource: 'player',
        targetId: playerId,
      });
      expect(row.afterSnapshot).toMatchObject(
        index === 2
          ? { status: 'failed', reply_verdict: 'rejected', reply_outcome: 'rejected' }
          : { status: 'applied', reply_verdict: 'unknown', reply_outcome: 'unconfirmed' },
      );
    }
  });

  it('publishes one moderation.ban event envelope per applied target', async () => {
    const cookie = await loginAsOwner(h);
    await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: {
        server_id: serverId,
        action_type: 'ban',
        player_ids: targetIds,
        reason: 'Event run',
        ban_length: '3d',
        confirm_bulk: true,
      },
    });

    const rows = await h.db
      .select({ kind: events.kind, payload: events.payload })
      .from(events)
      .where(and(eq(events.serverId, serverId), eq(events.kind, 'moderation.ban')));
    expect(rows).toHaveLength(5);

    const streamed = await h.redis.xrange(`events:server:${serverId}`, '-', '+');
    expect(streamed.length).toBeGreaterThanOrEqual(5);
  });

  it('counts a ban as applied, with its events row, when only the stream XADD fails (#66)', async () => {
    const cookie = await loginAsOwner(h);
    const xadd = vi.spyOn(h.redis, 'xadd').mockRejectedValueOnce(new Error('redis down'));
    let body: BulkResponse;
    try {
      const res = await h.app.inject({
        method: 'POST',
        url: URL,
        headers: { cookie },
        payload: {
          server_id: serverId,
          action_type: 'ban',
          player_ids: targetIds,
          reason: 'Stream outage',
          ban_length: '3d',
          confirm_bulk: true,
        },
      });
      expect(res.statusCode).toBe(200);
      body = res.json() as BulkResponse;
    } finally {
      xadd.mockRestore();
    }

    expect(body.applied).toBe(5);
    expect(body.failed).toBe(0);
    const ledger = await ledgerRows(targetIds);
    const eventRows = await h.db
      .select({ id: events.eventId })
      .from(events)
      .where(and(eq(events.serverId, serverId), eq(events.kind, 'moderation.ban')));
    expect(eventRows).toHaveLength(ledger.length);
  });

  it('exposes every bulk ban through the public federated banlist', async () => {
    const cookie = await loginAsOwner(h);
    await h.db
      .insert(banlistPublicationSettings)
      .values({ id: 1, enabled: true, publishScope: 'all_active' })
      .onConflictDoUpdate({
        target: banlistPublicationSettings.id,
        set: { enabled: true, publishScope: 'all_active' },
      });

    const before = await h.app.inject({
      method: 'GET',
      url: '/api/v1/public/banlist?format=json',
      headers: { cookie },
    });
    expect(before.statusCode).toBe(200);
    const beforeCount = (before.json() as { bans: unknown[] }).bans.length;

    await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: {
        server_id: serverId,
        action_type: 'ban',
        player_ids: targetIds,
        reason: 'Federated run',
        ban_length: '0',
        confirm_bulk: true,
      },
    });

    // The published list is cached for a few seconds (public-banlist.ts); the write above is not visible until it expires.
    for (const key of await h.redis.keys('public-banlist:v1:*')) await h.redis.del(key);

    const after = await h.app.inject({
      method: 'GET',
      url: '/api/v1/public/banlist?format=json',
      headers: { cookie },
    });
    expect(after.statusCode).toBe(200);
    expect((after.json() as { bans: unknown[] }).bans).toHaveLength(beforeCount + 5);
  });

  it('stops enforcing once the bulk time budget is spent and flags the rest', async () => {
    const cookie = await loginAsOwner(h);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    try {
      vi.mocked(sendRconCommandViaWorker).mockImplementation(async () => {
        vi.setSystemTime(new Date(Date.now() + 20_000));
        return okOutcome();
      });

      const res = await h.app.inject({
        method: 'POST',
        url: URL,
        headers: { cookie },
        payload: {
          server_id: serverId,
          action_type: 'ban',
          player_ids: targetIds,
          reason: 'Slow run',
          ban_length: '1d',
          confirm_bulk: true,
        },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json() as BulkResponse;
      expect(body.applied).toBe(2);
      expect(body.failed).toBe(3);
      expect(body.results.slice(2).every((row) => row.error === 'bulk_deadline_exceeded')).toBe(
        true,
      );
      expect(vi.mocked(sendRconCommandViaWorker).mock.calls).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describeIfDb('POST /api/v1/moderation-actions/bulk — RBAC', () => {
  beforeEach(async () => {
    vi.mocked(sendRconCommandViaWorker).mockReset();
    vi.mocked(sendRconCommandViaWorker).mockResolvedValue(okOutcome());
    await seedScenario(2);
  });

  afterEach(() => {
    invalidateAllPermissionCaches();
  });

  it('rejects an unauthenticated request with 401', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      payload: {
        server_id: serverId,
        action_type: 'kick',
        player_ids: [targetIds[0]],
        reason: 'Anon',
        confirm_bulk: true,
      },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ error: 'unauthenticated' });
  });

  it('rejects a signed-in user without panel access with 401', async () => {
    const actorId = await seedActorWithSquadPermissions({
      steamId64: NO_PANEL_STEAM,
      panelAccess: false,
      squadPermissionKeys: ['kick', 'ban'],
    });
    const cookie = await loginAsPlayerId(actorId);
    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: {
        server_id: serverId,
        action_type: 'kick',
        player_ids: [targetIds[0]],
        reason: 'No panel',
        confirm_bulk: true,
      },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ error: 'unauthenticated' });
  });

  it('lets a mod:kick role bulk-kick but denies a permanent bulk ban with required mod:ban_perm', async () => {
    const actorId = await seedActorWithSquadPermissions({
      steamId64: KICKER_STEAM,
      panelAccess: true,
      squadPermissionKeys: ['kick'],
    });
    const cookie = await loginAsPlayerId(actorId);

    const kick = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: {
        server_id: serverId,
        action_type: 'kick',
        player_ids: targetIds,
        reason: 'Kick allowed',
        confirm_bulk: true,
      },
    });
    expect(kick.statusCode).toBe(200);
    expect((kick.json() as BulkResponse).applied).toBe(2);

    const ban = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: {
        server_id: serverId,
        action_type: 'ban',
        player_ids: targetIds,
        reason: 'Ban denied',
        ban_length: '0',
        confirm_bulk: true,
      },
    });
    expect(ban.statusCode).toBe(403);
    expect(ban.json()).toMatchObject({ error: 'forbidden', required: ['mod:ban_perm'] });

    const temp = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: {
        server_id: serverId,
        action_type: 'ban',
        player_ids: targetIds,
        reason: 'Temp ban denied',
        ban_length: '7d',
        confirm_bulk: true,
      },
    });
    expect(temp.statusCode).toBe(403);
    expect(temp.json()).toMatchObject({ error: 'forbidden', required: ['mod:ban_temp'] });
  });

  it('gates a rule ban (nick/ip) on mod:ban_perm, which a role with Squad ban holds', async () => {
    const actorId = await seedActorWithSquadPermissions({
      steamId64: testSteamId(986003),
      panelAccess: true,
      squadPermissionKeys: ['kick', 'ban'],
    });
    const cookie = await loginAsPlayerId(actorId);
    // A nick rule never expires, so the route requires mod:ban_perm; a role with the
    // Squad `ban` permission holds it through rbac.
    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: {
        server_id: serverId,
        action_type: 'ban',
        player_ids: [targetIds[0]],
        reason: 'Rule ban gate',
        ban_subject: 'nick',
        confirm_bulk: true,
      },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as BulkResponse).applied).toBe(1);
  });
});

describeIfDb('POST /api/v1/moderation-actions/bulk — ban_subject', () => {
  beforeEach(async () => {
    vi.mocked(sendRconCommandViaWorker).mockReset();
    vi.mocked(sendRconCommandViaWorker).mockResolvedValue(okOutcome());
    await seedScenario(3);
    await h.db.delete(bannedNameRules).where(like(bannedNameRules.pattern, 'BulkTarget%'));
    await h.db.delete(bannedIpRules).where(like(bannedIpRules.pattern, '203.0.113.%'));
  });

  afterEach(() => {
    invalidateAllPermissionCaches();
  });

  const banPayload = (overrides: Record<string, unknown>) => ({
    server_id: serverId,
    action_type: 'ban',
    player_ids: [targetIds[0]],
    reason: 'Subject run',
    confirm_bulk: true,
    ...overrides,
  });

  it('eos forces the AdminBan target to the EOS id', async () => {
    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: banPayload({ ban_subject: 'eos', ban_length: '1d' }),
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as BulkResponse).applied).toBe(1);
    const [, opts] = vi.mocked(sendRconCommandViaWorker).mock.calls[0] ?? [];
    expect(opts?.command).toBe('AdminBan');
    expect(opts?.args?.[0]).toBe(targetEosIds[0]);
  });

  it('steam forces the AdminBan target to the SteamID64', async () => {
    const cookie = await loginAsOwner(h);
    const [row] = await h.db
      .select({ steamId64: players.steamId64 })
      .from(players)
      .where(eq(players.id, targetIds[0] as string));
    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: banPayload({ ban_subject: 'steam', ban_length: '1d' }),
    });
    expect(res.statusCode).toBe(200);
    const [, opts] = vi.mocked(sendRconCommandViaWorker).mock.calls[0] ?? [];
    expect(opts?.command).toBe('AdminBan');
    expect(opts?.args?.[0]).toBe(row?.steamId64?.toString());
  });

  it('eos on a target without an EOS id fails cleanly as eos_missing', async () => {
    const cookie = await loginAsOwner(h);
    await h.db
      .update(players)
      .set({ eosId: null })
      .where(eq(players.id, targetIds[0] as string));
    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: banPayload({ ban_subject: 'eos' }),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as BulkResponse;
    expect(body.results[0]).toMatchObject({ status: 'failed', error: 'eos_missing' });
    expect(vi.mocked(sendRconCommandViaWorker).mock.calls).toHaveLength(0);
    expect(await ledgerRows([targetIds[0] as string])).toHaveLength(0);
  });

  it('nick creates a banned_name_rules row, kicks once and ledgers name_ban', async () => {
    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: banPayload({ ban_subject: 'nick', reason: 'Ник читера' }),
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as BulkResponse).applied).toBe(1);

    // AdminKick, not AdminBan — a nick ban cannot live in Bans.cfg.
    const [, opts] = vi.mocked(sendRconCommandViaWorker).mock.calls[0] ?? [];
    expect(opts?.command).toBe('AdminKick');
    expect(opts?.args?.[0]).toBe(targetEosIds[0]);
    expect(String(opts?.args?.[1])).toContain('Ник читера');

    const [rule] = await h.db
      .select()
      .from(bannedNameRules)
      .where(eq(bannedNameRules.pattern, 'BulkTarget0'));
    expect(rule).toMatchObject({ matchType: 'exact', action: 'kick', isActive: true });

    const rows = await ledgerRows([targetIds[0] as string]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.actionType).toBe('name_ban');
    expect(rows[0]?.context).toMatchObject({
      ban_subject: 'nick',
      rule_id: rule?.id,
      pattern: 'BulkTarget0',
      kick_enqueued: true,
      kick_outcome: 'replied',
    });
  });

  it('audits the outcome of the kick a nick ban sends (#182)', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie: await loginAsOwner(h) },
      payload: banPayload({ ban_subject: 'nick', reason: 'Ник читера' }),
    });
    expect(res.statusCode).toBe(200);

    const row = await assertAuditRow(h, {
      action: 'moderation.bulk_action',
      resource: 'player',
      targetId: targetIds[0] as string,
    });
    expect(row.afterSnapshot).toMatchObject({ status: 'applied', kick_outcome: 'replied' });
  });

  it.each([
    ['timeout', { reason: 'timeout', stage: 'indeterminate' }, 'indeterminate'],
    ['worker_rejected', { reason: 'worker_rejected', stage: 'not_sent' }, 'not_sent'],
    [
      'game_rejected',
      { reason: 'game_rejected', code: 'player_not_found', detail: 'Could not find player x' },
      'rejected',
    ],
  ])(
    'does not record the nick-ban kick as enqueued when the worker outcome is %s (#192)',
    async (_name, failure, kickOutcome) => {
      vi.mocked(sendRconCommandViaWorker).mockResolvedValue({
        attempted: true,
        ok: false,
        requestId: 'req-bulk-kick',
        via: 'worker-rcon',
        ...failure,
      } as WorkerRconCommandOutcome);

      const res = await h.app.inject({
        method: 'POST',
        url: URL,
        headers: { cookie: await loginAsOwner(h) },
        payload: banPayload({ ban_subject: 'nick', reason: 'Ник читера' }),
      });

      expect(res.statusCode).toBe(200);
      const rows = await ledgerRows([targetIds[0] as string]);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.context).toMatchObject({
        kick_enqueued: false,
        kick_outcome: kickOutcome,
        kick_detail: failure.reason,
      });
    },
  );

  it('reusing an existing nick rule still applies and ledgers the same rule_id', async () => {
    const cookie = await loginAsOwner(h);
    for (let i = 0; i < 2; i++) {
      const res = await h.app.inject({
        method: 'POST',
        url: URL,
        headers: { cookie },
        payload: banPayload({ ban_subject: 'nick' }),
      });
      expect((res.json() as BulkResponse).applied).toBe(1);
    }
    const rules = await h.db
      .select()
      .from(bannedNameRules)
      .where(eq(bannedNameRules.pattern, 'BulkTarget0'));
    expect(rules).toHaveLength(1);
    const rows = await ledgerRows([targetIds[0] as string]);
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.actionType === 'name_ban')).toBe(true);
  });

  it('ip creates a banned_ip_rules row from last_known_ip and kicks', async () => {
    const cookie = await loginAsOwner(h);
    await h.db
      .update(players)
      .set({ lastKnownIp: '203.0.113.55' })
      .where(eq(players.id, targetIds[0] as string));
    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: banPayload({ ban_subject: 'ip' }),
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as BulkResponse).applied).toBe(1);

    const [, opts] = vi.mocked(sendRconCommandViaWorker).mock.calls[0] ?? [];
    expect(opts?.command).toBe('AdminKick');

    const [rule] = await h.db
      .select()
      .from(bannedIpRules)
      .where(eq(bannedIpRules.pattern, '203.0.113.55'));
    expect(rule).toMatchObject({ isActive: true });

    const rows = await ledgerRows([targetIds[0] as string]);
    expect(rows[0]?.actionType).toBe('ip_ban');
    expect(rows[0]?.context).toMatchObject({ ban_subject: 'ip', pattern: '203.0.113.55' });
  });

  it('ip on a target without a recorded address fails as ip_missing', async () => {
    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: banPayload({ ban_subject: 'ip' }),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as BulkResponse;
    expect(body.results[0]).toMatchObject({ status: 'failed', error: 'ip_missing' });
    expect(vi.mocked(sendRconCommandViaWorker).mock.calls).toHaveLength(0);
  });

  it('reverting a name_ban deactivates the backing rule and marks the row', async () => {
    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: banPayload({ ban_subject: 'nick' }),
    });
    const banRow = (res.json() as BulkResponse).results[0];
    expect(banRow?.status).toBe('applied');

    const revert = await h.app.inject({
      method: 'POST',
      url: `/api/v1/moderation-actions/${banRow?.moderation_action_id}/revert`,
      headers: { cookie },
      payload: { reason: 'разбан тест' },
    });
    expect(revert.statusCode).toBe(200);
    expect((revert.json() as { action: { action_type: string } }).action.action_type).toBe('unban');

    const [rule] = await h.db
      .select({ isActive: bannedNameRules.isActive })
      .from(bannedNameRules)
      .where(eq(bannedNameRules.pattern, 'BulkTarget0'));
    expect(rule?.isActive).toBe(false);

    const [banLedger] = await h.db
      .select({ revertedAt: moderationActions.revertedAt })
      .from(moderationActions)
      .where(eq(moderationActions.id, banRow?.moderation_action_id as string));
    expect(banLedger?.revertedAt).not.toBeNull();

    // A second revert is a conflict, same as a Bans.cfg ban.
    const second = await h.app.inject({
      method: 'POST',
      url: `/api/v1/moderation-actions/${banRow?.moderation_action_id}/revert`,
      headers: { cookie },
      payload: { reason: 'повторно' },
    });
    expect(second.statusCode).toBe(409);
  });

  it('reverts an ip_ban the same way — rule off, no Bans.cfg involved', async () => {
    const cookie = await loginAsOwner(h);
    await h.db
      .update(players)
      .set({ lastKnownIp: '203.0.113.66' })
      .where(eq(players.id, targetIds[0] as string));
    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: banPayload({ ban_subject: 'ip' }),
    });
    const banRow = (res.json() as BulkResponse).results[0];

    const revert = await h.app.inject({
      method: 'POST',
      url: `/api/v1/moderation-actions/${banRow?.moderation_action_id}/revert`,
      headers: { cookie },
      payload: { reason: 'разбан ip' },
    });
    expect(revert.statusCode).toBe(200);

    const [rule] = await h.db
      .select({ isActive: bannedIpRules.isActive })
      .from(bannedIpRules)
      .where(eq(bannedIpRules.pattern, '203.0.113.66'));
    expect(rule?.isActive).toBe(false);
  });
});

describeIfDb('POST /api/v1/moderation-actions/bulk reason tokens', () => {
  it('refuses a reason that still carries a template token and sends nothing', async () => {
    vi.mocked(sendRconCommandViaWorker).mockReset();
    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { cookie },
      payload: {
        server_id: '019e2000-0000-7000-8000-000000000001',
        action_type: 'warn',
        player_ids: ['019e2000-0000-7000-8000-000000000002'],
        reason: 'Rules of {server}',
        confirm_bulk: true,
      },
    });

    expect(res.statusCode).toBe(400);
    expect(res.body).toContain('unresolved_template_token');
    expect(sendRconCommandViaWorker).not.toHaveBeenCalled();
  });
});
