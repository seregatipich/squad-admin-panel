import {
  externalBanSources,
  externalBans,
  moderationActions,
  playerApiTokens,
  players,
  rolePermissions,
  roleSquadPermissions,
  roles,
  servers,
} from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { mintApiToken } from '../../src/lib/api-tokens.js';
import { invalidateAllPermissionCaches } from '../../src/lib/rbac.js';
import type { WorkerRconCommandOutcome } from '../../src/lib/rcon-worker-command.js';
import { createSession } from '../../src/lib/sessions.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness, makeFakeBridge } from './harness.js';

vi.mock('../../src/lib/rcon-worker-command.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/rcon-worker-command.js')>()),
  sendRconCommandViaWorker: vi.fn(),
}));

import { sendRconCommandViaWorker } from '../../src/lib/rcon-worker-command.js';

const OWNER_STEAM = testSteamId(942501);
const TARGET_STEAM = testSteamId(942502);
let nextActorSteam = testSteamId(942600);

let h: IntegrationHarness;
let targetId: string;
let serverId: string;
let externalBanId: string;

function okOutcome(): WorkerRconCommandOutcome {
  return {
    attempted: true,
    ok: true,
    requestId: 'perm-matrix',
    response: 'ok',
    reply: { verdict: 'unknown' },
    outcome: 'unconfirmed',
    via: 'worker-rcon',
  } as WorkerRconCommandOutcome;
}

/**
 * Logs in a player whose role holds the live-Squad permission plus exactly the
 * given `mod:*` keys (explicit-permissions mode), the shape a ban_temp-only
 * or kick-only moderator has.
 */
async function sessionWith(
  squadPermission: 'ban' | 'kick' | null,
  keys: string[],
): Promise<Record<string, string>> {
  const roleId = uuidv7();
  await h.db.insert(roles).values({
    id: roleId,
    name: `PermMatrix-${roleId}`,
    color: '#3366AA',
    panelAccess: true,
    explicitPermissions: true,
  });
  await h.db
    .insert(rolePermissions)
    .values(keys.map((permissionKey) => ({ roleId, permissionKey })));
  if (squadPermission) {
    await h.db.insert(roleSquadPermissions).values({ roleId, squadPermissionKey: squadPermission });
  }
  const [actor] = await h.db
    .insert(players)
    .values({
      steamId64: nextActorSteam++,
      canonicalName: `PermMatrixActor${roleId.slice(-6)}`,
      canonicalNameNormalized: `permmatrixactor${roleId.slice(-6)}`,
      roleId,
    })
    .returning({ id: players.id });
  if (!actor) throw new Error('actor missing');
  invalidateAllPermissionCaches();
  const { token } = await createSession(h.db, h.redis, {
    playerId: actor.id,
    ip: null,
    userAgent: 'moderation-permission-matrix-test',
    ttlMs: 21_600_000,
  });
  return { cookie: `__Host-sid=${token}`, 'content-type': 'application/json' };
}

async function ledgerCount(): Promise<number> {
  const rows = await h.db
    .select({ id: moderationActions.id })
    .from(moderationActions)
    .where(eq(moderationActions.playerId, targetId));
  return rows.length;
}

function singleUrl(): string {
  return `/api/v1/players/${targetId}/moderation-actions`;
}

beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: OWNER_STEAM },
    bridge: makeFakeBridge(),
  });
  const [target] = await h.db
    .insert(players)
    .values({
      steamId64: TARGET_STEAM,
      canonicalName: 'PermMatrixTarget',
      canonicalNameNormalized: 'permmatrixtarget',
      eosId: 'eos-permmatrixtarget',
    })
    .returning({ id: players.id });
  if (!target) throw new Error('target missing');
  targetId = target.id;

  serverId = uuidv7();
  await h.db
    .insert(servers)
    .values({ id: serverId, displayName: 'Perm Matrix', slug: `perm-matrix-${serverId}` });

  const sourceId = uuidv7();
  await h.db.insert(externalBanSources).values({
    id: sourceId,
    name: `perm-matrix-${sourceId}`,
    url: 'https://collabans.example.com/perm-matrix.cfg',
    format: 'squad_bans_cfg',
    trustLevel: 'normal',
    discordUrl: 'https://discord.gg/example',
  });
  const [ban] = await h.db
    .insert(externalBans)
    .values({
      sourceId,
      steamId64: TARGET_STEAM.toString(),
      nickname: 'PermMatrixTarget',
      reason: 'aimbot',
      adminName: 'ExternalAdmin',
      issuedAt: new Date('2026-01-01T00:00:00Z'),
      expiresAt: null,
    })
    .returning({ id: externalBans.id });
  if (!ban) throw new Error('external ban missing');
  externalBanId = ban.id;
}, 60_000);

afterAll(async () => {
  await h?.cleanup();
});

beforeEach(() => {
  vi.mocked(sendRconCommandViaWorker).mockReset();
  vi.mocked(sendRconCommandViaWorker).mockResolvedValue(okOutcome());
});

describeIfDb('moderation routes require the mod:* key of the action', () => {
  it('refuses a permanent ban on the single-player route to a mod:ban_temp-only moderator', async () => {
    const before = await ledgerCount();
    const res = await h.app.inject({
      method: 'POST',
      url: singleUrl(),
      headers: await sessionWith('ban', ['mod:ban_temp']),
      payload: JSON.stringify({ action_type: 'ban', reason: 'x', server_id: serverId }),
    });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'forbidden', required: 'mod:ban_perm' });
    expect(sendRconCommandViaWorker).not.toHaveBeenCalled();
    expect(await ledgerCount()).toBe(before);
  });

  it('lets a mod:ban_temp-only moderator ban for a limited time on the single-player route', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: singleUrl(),
      headers: await sessionWith('ban', ['mod:ban_temp']),
      payload: JSON.stringify({
        action_type: 'ban',
        reason: 'x',
        server_id: serverId,
        ban_length: '7d',
      }),
    });

    expect(res.statusCode).toBe(200);
  });

  it('refuses a permanent ban on the bulk route to a mod:ban_temp-only moderator', async () => {
    const before = await ledgerCount();
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/moderation-actions/bulk',
      headers: await sessionWith('ban', ['mod:ban_temp']),
      payload: JSON.stringify({
        server_id: serverId,
        action_type: 'ban',
        player_ids: [targetId],
        reason: 'x',
        ban_length: '0',
        confirm_bulk: true,
      }),
    });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'forbidden', required: 'mod:ban_perm' });
    expect(await ledgerCount()).toBe(before);
    expect(sendRconCommandViaWorker).not.toHaveBeenCalled();
  });

  it('refuses a permanent local ban of an external ban to a mod:ban_temp-only moderator', async () => {
    const before = await ledgerCount();
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/players/${targetId}/external-bans/${externalBanId}/local-ban`,
      headers: await sessionWith('ban', ['mod:ban_temp']),
      payload: JSON.stringify({ server_id: serverId, reason: 'x', ban_length: '0' }),
    });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'forbidden', required: 'mod:ban_perm' });
    expect(await ledgerCount()).toBe(before);
    expect(sendRconCommandViaWorker).not.toHaveBeenCalled();
  });

  it('refuses a warning to a mod:kick-only moderator', async () => {
    const before = await ledgerCount();
    const res = await h.app.inject({
      method: 'POST',
      url: singleUrl(),
      headers: await sessionWith('kick', ['mod:kick']),
      payload: JSON.stringify({ action_type: 'warn', reason: 'x', server_id: serverId }),
    });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'forbidden', required: 'mod:warn' });
    expect(await ledgerCount()).toBe(before);
    expect(sendRconCommandViaWorker).not.toHaveBeenCalled();
  });

  it('lets a mod:kick-only moderator kick', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: singleUrl(),
      headers: await sessionWith('kick', ['mod:kick']),
      payload: JSON.stringify({ action_type: 'kick', reason: 'x', server_id: serverId }),
    });

    expect(res.statusCode).toBe(200);
  });

  it('refuses a permanent ban to a mod:ban_temp token because the token carries no Squad ban', async () => {
    const roleId = uuidv7();
    await h.db.insert(roles).values({
      id: roleId,
      name: `PermMatrixToken-${roleId}`,
      color: '#3366AA',
      panelAccess: true,
    });
    await h.db.insert(roleSquadPermissions).values({ roleId, squadPermissionKey: 'ban' });
    const [actor] = await h.db
      .insert(players)
      .values({
        steamId64: nextActorSteam++,
        canonicalName: `PermMatrixTokenActor${roleId.slice(-6)}`,
        canonicalNameNormalized: `permmatrixtokenactor${roleId.slice(-6)}`,
        roleId,
      })
      .returning({ id: players.id });
    if (!actor) throw new Error('actor missing');
    const minted = mintApiToken();
    await h.db.insert(playerApiTokens).values({
      id: minted.id,
      playerId: actor.id,
      name: `perm-matrix-${minted.id}`,
      tokenHash: minted.tokenHash,
      scopes: ['mod:ban_temp'],
    });
    invalidateAllPermissionCaches();
    const before = await ledgerCount();

    const res = await h.app.inject({
      method: 'POST',
      url: singleUrl(),
      headers: { authorization: `Bearer ${minted.plaintext}`, 'content-type': 'application/json' },
      payload: JSON.stringify({ action_type: 'ban', reason: 'x', server_id: serverId }),
    });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'forbidden', required: 'ban' });
    expect(sendRconCommandViaWorker).not.toHaveBeenCalled();
    expect(await ledgerCount()).toBe(before);
  });

  it('refuses a kick to a moderator holding mod:kick and mod:warn but no Squad kick', async () => {
    const before = await ledgerCount();
    const res = await h.app.inject({
      method: 'POST',
      url: singleUrl(),
      headers: await sessionWith(null, ['mod:kick', 'mod:warn']),
      payload: JSON.stringify({ action_type: 'kick', reason: 'x', server_id: serverId }),
    });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'forbidden', required: 'kick' });
    expect(sendRconCommandViaWorker).not.toHaveBeenCalled();
    expect(await ledgerCount()).toBe(before);
  });
});
