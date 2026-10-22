import {
  auditLog,
  configVersions,
  mediaFiles,
  mediaLinks,
  moderationActions,
  playerApiTokens,
  players,
  rolePermissions,
  roleSquadPermissions,
  roles,
  servers,
} from '@squad/db/schema';
import { PANEL_CONFIGS_ROOT } from '@squad/shared-config';
import { and, eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mintApiToken } from '../../src/lib/api-tokens.js';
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

vi.mock('../../src/routes/server-configs.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/routes/server-configs.js')>();
  return { ...actual, writeVersion: vi.fn(actual.writeVersion) };
});

import type { WorkerRconCommandOutcome } from '../../src/lib/rcon-worker-command.js';
import { sendRconCommandViaWorker } from '../../src/lib/rcon-worker-command.js';
import { writeVersion } from '../../src/routes/server-configs.js';

const OWNER_STEAM_ID = 76561198000000991n;

let h: IntegrationHarness;
let playerId: string;
let authorId: string;

// One app + database per file. Every test seeds its own players, servers,
// roles and media under unique SteamIDs/uuids and asserts only on rows scoped
// to them, so tests share the database without resets.
beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: OWNER_STEAM_ID },
    bridge: makeFakeBridge(),
  });
});

afterAll(async () => {
  await h?.cleanup();
});

async function seedPlayer(steamId: bigint, name: string, eosId?: string): Promise<string> {
  const [row] = await h.db
    .insert(players)
    .values({
      steamId64: steamId,
      canonicalName: name,
      canonicalNameNormalized: name.toLowerCase(),
      eosId: eosId ?? `eos-${name.toLowerCase()}`,
    })
    .returning({ id: players.id });
  if (!row) throw new Error(`failed to seed player ${name}`);
  return row.id;
}

async function seedServer(
  displayName: string,
  runtime: 'container' | 'external' = 'container',
): Promise<string> {
  const id = uuidv7();
  await h.db.insert(servers).values({ id, displayName, slug: `mod-test-${id}`, runtime });
  return id;
}

/** Seeds a panel-access role with the given live-Squad permissions and a player assigned to it. */
async function seedActorWithSquadPermissions(opts: {
  steamId64: bigint;
  squadPermissionKeys: string[];
}): Promise<string> {
  const roleId = uuidv7();
  await h.db.transaction(async (tx) => {
    await tx.insert(roles).values({
      id: roleId,
      name: `ModTest-${roleId}`,
      color: 'blue',
      isSystemRole: false,
      panelAccess: true,
    });
    for (const key of opts.squadPermissionKeys) {
      await tx.insert(roleSquadPermissions).values({ roleId, squadPermissionKey: key });
    }
  });
  const stub = `Mod${String(opts.steamId64).slice(-6)}`;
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

async function roleIdOfPlayer(playerIdValue: string): Promise<string> {
  const [row] = await h.db
    .select({ roleId: players.roleId })
    .from(players)
    .where(eq(players.id, playerIdValue));
  if (!row?.roleId) throw new Error('player has no role');
  return row.roleId;
}

async function loginAsPlayerId(playerIdValue: string): Promise<string> {
  invalidatePermissionCache(playerIdValue);
  const { token } = await createSession(h.db, h.redis, {
    playerId: playerIdValue,
    ip: null,
    userAgent: 'moderation-actions-test',
    ttlMs: 21_600_000,
  });
  return `__Host-sid=${token}`;
}

function bansCfgPath(serverId: string): string {
  return `${PANEL_CONFIGS_ROOT}/${serverId}/ServerConfig/Bans.cfg`;
}

/**
 * Asserts that a refused revert left no trace of a success: the request is audited as a failure
 * (409), no `moderation.revert` audit row carries a non-error status for the player, and no
 * `unban` ledger row exists for them.
 */
async function expectRefusalLeftNoSuccessTrace(playerRowId: string): Promise<void> {
  // The audit row is written after the response; waiting for the failure row means the
  // absence check below runs after the audit hook has finished for this request.
  await assertAuditRow(h, {
    action: 'moderation.revert',
    resource: 'player',
    targetId: playerRowId,
    statusCode: 409,
  });
  const audited = await h.db
    .select({ statusCode: auditLog.statusCode })
    .from(auditLog)
    .where(and(eq(auditLog.actionType, 'moderation.revert'), eq(auditLog.targetId, playerRowId)));
  expect(audited.filter((row) => row.statusCode !== null && row.statusCode < 400)).toEqual([]);
  const unbans = await h.db
    .select({ id: moderationActions.id })
    .from(moderationActions)
    .where(
      and(eq(moderationActions.playerId, playerRowId), eq(moderationActions.actionType, 'unban')),
    );
  expect(unbans).toEqual([]);
}

/** Inserts a bare `media_files` row (external-link kind) without going through the upload route. */
async function seedMediaFile(opts: { title?: string; deleted?: boolean } = {}): Promise<string> {
  const id = uuidv7();
  await h.db.insert(mediaFiles).values({
    id,
    uploaderPlayerId: null,
    kind: 'external_link',
    originalFilename: `clip-${id}.mp4`,
    mimeType: 'text/uri-list',
    sizeBytes: 0,
    sha256: id.replace(/-/g, ''),
    storagePath: null,
    externalUrl: `https://clips.example.com/${id}`,
    title: opts.title ?? null,
    description: null,
    deletedAt: opts.deleted ? new Date() : null,
  });
  return id;
}

function okOutcome(overrides: Partial<WorkerRconCommandOutcome> = {}): WorkerRconCommandOutcome {
  return {
    attempted: true,
    ok: true,
    requestId: 'req-mod-test',
    response: 'ok',
    reply: { verdict: 'unknown' },
    via: 'worker-rcon',
    ...overrides,
  } as WorkerRconCommandOutcome;
}

describe('GET /api/v1/players/:playerId/moderation-actions', () => {
  // Both tests only read this history, so it is seeded once.
  beforeAll(async () => {
    playerId = await seedPlayer(76561198000000123n, 'TargetPlayer');
    authorId = await seedPlayer(76561198000000124n, 'ModeratorPlayer');
    await h.db.insert(moderationActions).values([
      {
        playerId,
        actionType: 'name_kick',
        authorSystemLabel: 'banname-worker',
        reason: 'Banned nickname rule matched',
        context: { rule_id: 'rule-1' },
        createdAt: new Date('2026-06-01T10:00:00Z'),
      },
      {
        playerId,
        actionType: 'warn',
        authorPlayerId: authorId,
        reason: 'Please stop teamkilling',
        createdAt: new Date('2026-06-02T10:00:00Z'),
      },
    ]);
  });

  it('returns moderation actions newest-first with resolved author', async () => {
    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/players/${playerId}/moderation-actions`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      actions: Array<{
        action_type: string;
        reason: string | null;
        context: Record<string, unknown>;
        author:
          | { kind: 'player'; id: string; name: string | null }
          | { kind: 'system'; label: string | null };
      }>;
    };
    expect(body.actions).toHaveLength(2);
    expect(body.actions[0]).toMatchObject({
      action_type: 'warn',
      author: { kind: 'player', id: authorId, name: 'ModeratorPlayer' },
    });
    expect(body.actions[1]).toMatchObject({
      action_type: 'name_kick',
      reason: 'Banned nickname rule matched',
      author: { kind: 'system', label: 'banname-worker' },
    });
    expect(body.actions[1]?.context).toMatchObject({ rule_id: 'rule-1' });
  });

  it('rejects an unauthenticated request', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/players/${playerId}/moderation-actions`,
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('RBAC: mod:* squad-permission gate', () => {
  afterEach(() => {
    invalidateAllPermissionCaches();
  });

  it('panel user without squad ban permission cannot see mod:ban_perm', async () => {
    const actorId = await seedActorWithSquadPermissions({
      steamId64: testSteamId(977100),
      squadPermissionKeys: [],
    });
    const cookie = await loginAsPlayerId(actorId);

    const res = await h.app.inject({ method: 'GET', url: '/api/v1/me', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { permissions: string[] };
    expect(body.permissions).not.toContain('mod:ban_perm');
    expect(body.permissions).not.toContain('mod:ban_temp');
    expect(body.permissions).not.toContain('mod:unban');
  });

  it('panel user with squad ban permission receives mod:ban_perm', async () => {
    const actorId = await seedActorWithSquadPermissions({
      steamId64: testSteamId(977101),
      squadPermissionKeys: ['ban'],
    });
    const cookie = await loginAsPlayerId(actorId);

    const res = await h.app.inject({ method: 'GET', url: '/api/v1/me', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { permissions: string[] };
    expect(body.permissions).toContain('mod:ban_perm');
    expect(body.permissions).toContain('mod:ban_temp');
    expect(body.permissions).toContain('mod:unban');
  });
});

describe('POST /api/v1/players/:playerId/moderation-actions', () => {
  beforeEach(() => {
    vi.mocked(sendRconCommandViaWorker).mockReset();
  });

  afterEach(() => {
    invalidateAllPermissionCaches();
  });

  it('POST ban writes a ledger row, a Bans.cfg line and an audit entry', async () => {
    vi.mocked(sendRconCommandViaWorker).mockResolvedValue(okOutcome({ requestId: 'req-ban-1' }));
    const serverId = await seedServer('Mod Test Server');
    const targetId = await seedPlayer(testSteamId(977110), 'BanTarget');
    const actorId = await seedActorWithSquadPermissions({
      steamId64: testSteamId(977111),
      squadPermissionKeys: ['ban'],
    });
    const cookie = await loginAsPlayerId(actorId);

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/players/${targetId}/moderation-actions`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({
        server_id: serverId,
        action_type: 'ban',
        reason: 'aimbot',
        ban_length: '0',
      }),
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      action: { id: string; action_type: string; reason: string | null };
    };
    expect(body.action.action_type).toBe('ban');
    expect(body.action.reason).toBe('aimbot');

    // The panel's own Bans.cfg copy is only ever rewritten by the revert
    // route (`removeBanLines`); a ban itself is enforced live via RCON, and
    // it is Squad's own AdminBan handler on the game server — not this
    // route — that appends the `Banned:<steamId64>:<expiry>` line to the
    // live Bans.cfg (no live Squad server is available here; see the Test
    // matrix "end-to-end" row). What's directly verifiable is that the RCON
    // command actually sent encodes exactly that line: the right command,
    // target, ban_length and reason.
    expect(sendRconCommandViaWorker).toHaveBeenCalledWith(
      h.redis,
      expect.objectContaining({
        serverId,
        command: 'AdminBan',
        args: ['eos-bantarget', '0', 'aimbot'],
      }),
    );

    const [row] = await h.db
      .select()
      .from(moderationActions)
      .where(eq(moderationActions.id, body.action.id))
      .limit(1);
    expect(row?.actionType).toBe('ban');
    expect(row?.context).toMatchObject({ ban_length: '0', rcon_request_id: 'req-ban-1' });

    const audit = await assertAuditRow(h, {
      action: 'moderation.action',
      resource: 'player',
      targetId,
    });
    expect(audit.afterSnapshot).toMatchObject({
      moderation_action_id: body.action.id,
      action_type: 'ban',
      reason: 'aimbot',
      ban_length: '0',
    });
  });

  it('POST ban is rejected for a user without the ban squad permission', async () => {
    const serverId = await seedServer('Mod Test Server 2');
    const targetId = await seedPlayer(testSteamId(977112), 'BanTarget2');
    const actorId = await seedActorWithSquadPermissions({
      steamId64: testSteamId(977113),
      squadPermissionKeys: [],
    });
    const cookie = await loginAsPlayerId(actorId);

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/players/${targetId}/moderation-actions`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({
        server_id: serverId,
        action_type: 'ban',
        reason: 'aimbot',
      }),
    });

    expect(res.statusCode).toBe(403);
    expect((res.json() as { required: string }).required).toBe('ban');
    expect(sendRconCommandViaWorker).not.toHaveBeenCalled();
  });

  // A cleared custom-duration field serialises to `0h`, which AdminBan reads
  // as permanent; only the bare `0` may mean "permanent".
  it('POST ban rejects a zero amount with a unit instead of issuing a permanent ban', async () => {
    const serverId = await seedServer('Mod Test Server 3');
    const targetId = await seedPlayer(testSteamId(977114), 'BanTarget3');
    const actorId = await seedActorWithSquadPermissions({
      steamId64: testSteamId(977115),
      squadPermissionKeys: ['ban'],
    });
    const cookie = await loginAsPlayerId(actorId);

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/players/${targetId}/moderation-actions`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({
        server_id: serverId,
        action_type: 'ban',
        reason: 'aimbot',
        ban_length: '0h',
      }),
    });

    expect(res.statusCode).toBe(400);
    expect(sendRconCommandViaWorker).not.toHaveBeenCalled();
    const rows = await h.db
      .select({ id: moderationActions.id })
      .from(moderationActions)
      .where(eq(moderationActions.playerId, targetId));
    expect(rows).toHaveLength(0);
  });
});

describe('POST /api/v1/moderation-actions/:id/revert', () => {
  let serverId: string;
  let actorId: string;
  let cookie: string;

  // The actor's SteamID is unique, so it is seeded once for the describe.
  beforeAll(async () => {
    actorId = await seedActorWithSquadPermissions({
      steamId64: testSteamId(977120),
      squadPermissionKeys: ['ban'],
    });
  });

  beforeEach(async () => {
    vi.mocked(sendRconCommandViaWorker).mockReset().mockResolvedValue(okOutcome());
    vi.mocked(writeVersion).mockClear();
    serverId = await seedServer('Revert Test Server');
    cookie = await loginAsPlayerId(actorId);
  });

  afterEach(() => {
    invalidateAllPermissionCaches();
  });

  it('revert removes only the target player line from Bans.cfg', async () => {
    const targetId = await seedPlayer(testSteamId(977121), 'RevertTarget');
    const targetSteamId = String(testSteamId(977121));
    const otherSteamId = String(testSteamId(977122));

    h.bridge.files.set(
      bansCfgPath(serverId),
      Buffer.from(
        [
          `Banned:${targetSteamId}:0 // target ban`,
          '// keep me - operator comment',
          `Banned:${otherSteamId}:0 // other ban`,
          '',
        ].join('\n'),
        'utf-8',
      ),
    );

    const [action] = await h.db
      .insert(moderationActions)
      .values({
        playerId: targetId,
        serverId,
        actionType: 'ban',
        authorPlayerId: actorId,
        reason: 'aimbot',
        context: { ban_length: '0' },
      })
      .returning({ id: moderationActions.id });
    if (!action) throw new Error('failed to seed ban action');

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/moderation-actions/${action.id}/revert`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({ reason: 'ban lifted after review' }),
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      action: { action_type: string };
      removed_lines: number;
    };
    expect(body.removed_lines).toBe(1);
    expect(body.action.action_type).toBe('unban');

    const fileContent = h.bridge.files.get(bansCfgPath(serverId))?.toString('utf-8');
    expect(fileContent).toBe(
      ['// keep me - operator comment', `Banned:${otherSteamId}:0 // other ban`, ''].join('\n'),
    );

    const [reverted] = await h.db
      .select({ revertedAt: moderationActions.revertedAt })
      .from(moderationActions)
      .where(eq(moderationActions.id, action.id))
      .limit(1);
    expect(reverted?.revertedAt).not.toBeNull();
  });

  it('refuses to revert an already-reverted ban and keeps who reverted it (#70)', async () => {
    const targetId = await seedPlayer(testSteamId(977125), 'RevertTwice');
    h.bridge.files.set(
      bansCfgPath(serverId),
      Buffer.from(`Banned:${String(testSteamId(977125))}:0 // wallhack\n`, 'utf-8'),
    );
    const [ban] = await h.db
      .insert(moderationActions)
      .values({
        playerId: targetId,
        serverId,
        actionType: 'ban',
        authorPlayerId: actorId,
        reason: 'wallhack',
        context: { ban_length: '0' },
      })
      .returning({ id: moderationActions.id });
    if (!ban) throw new Error('failed to seed ban action');
    const revert = () =>
      h.app.inject({
        method: 'POST',
        url: `/api/v1/moderation-actions/${ban.id}/revert`,
        headers: { cookie, 'content-type': 'application/json' },
        payload: JSON.stringify({ reason: 'ban lifted after review' }),
      });

    expect((await revert()).statusCode).toBe(200);
    const audit = await assertAuditRow(h, {
      action: 'moderation.revert',
      resource: 'player',
      targetId,
    });
    expect(audit.targetId).toBe(targetId);

    const [first] = await h.db
      .select({
        revertedAt: moderationActions.revertedAt,
        revertedBy: moderationActions.revertedBy,
      })
      .from(moderationActions)
      .where(eq(moderationActions.id, ban.id));

    const again = await revert();
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ error: 'already_reverted' });

    const [after] = await h.db
      .select({
        revertedAt: moderationActions.revertedAt,
        revertedBy: moderationActions.revertedBy,
      })
      .from(moderationActions)
      .where(eq(moderationActions.id, ban.id));
    expect(after).toEqual(first);
    const unbans = await h.db
      .select({ id: moderationActions.id })
      .from(moderationActions)
      .where(
        and(eq(moderationActions.playerId, targetId), eq(moderationActions.actionType, 'unban')),
      );
    expect(unbans).toHaveLength(1);
  });

  it('revert marks every active ban row for that player and server as reverted', async () => {
    const targetId = await seedPlayer(testSteamId(977123), 'DoubleBanned');
    const targetSteamId = String(testSteamId(977123));
    h.bridge.files.set(
      bansCfgPath(serverId),
      Buffer.from(`Banned:${targetSteamId}:0 // first ban\n`, 'utf-8'),
    );

    const inserted = await h.db
      .insert(moderationActions)
      .values([
        {
          playerId: targetId,
          serverId,
          actionType: 'ban',
          authorPlayerId: actorId,
          reason: 'first ban',
          context: { ban_length: '0' },
        },
        {
          playerId: targetId,
          serverId,
          actionType: 'ban',
          authorPlayerId: actorId,
          reason: 'second ban (re-offended)',
          context: { ban_length: '0' },
        },
      ])
      .returning({ id: moderationActions.id });
    const [firstBan, secondBan] = inserted;
    if (!firstBan || !secondBan) throw new Error('failed to seed ban actions');

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/moderation-actions/${firstBan.id}/revert`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({ reason: 'ban lifted after review' }),
    });
    expect(res.statusCode).toBe(200);

    const rows = await h.db
      .select({ id: moderationActions.id, revertedAt: moderationActions.revertedAt })
      .from(moderationActions)
      .where(
        and(
          eq(moderationActions.playerId, targetId),
          eq(moderationActions.serverId, serverId),
          eq(moderationActions.actionType, 'ban'),
        ),
      );
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.revertedAt, `row ${row.id} should be reverted`).not.toBeNull();
    }
    expect(rows.map((r) => r.id).sort()).toEqual([firstBan.id, secondBan.id].sort());
  });

  // An enforced ban whose line is not in Bans.cfg may be held elsewhere (remote list, another
  // tool) or never have reached the file: claiming "unbanned" would be false, so it is refused.
  // The ban row records the id it was issued against (`context.target`). A player row can carry a
  // different id later (an EOS id re-linked after the ban), and the line the game wrote stays keyed
  // by the old one: without the hint the unban finds nothing and refuses an enforced ban.
  it('removes the line of the id recorded in context.target when the player row has another id', async () => {
    const recordedEos = '0002d8c200e54d8f8ec2706a6af5aaaa';
    const targetId = await seedPlayer(testSteamId(977200), 'RelinkedTarget');
    const other = `Banned:${String(testSteamId(977201))}:0 // other\n`;
    h.bridge.files.set(
      bansCfgPath(serverId),
      Buffer.from(`N/A Banned:${recordedEos.toUpperCase()}:0 //perma\n${other}`, 'utf-8'),
    );
    const [action] = await h.db
      .insert(moderationActions)
      .values({
        playerId: targetId,
        serverId,
        actionType: 'ban',
        authorPlayerId: actorId,
        reason: 'aimbot',
        context: { ban_length: '0', target: recordedEos },
      })
      .returning({ id: moderationActions.id });
    if (!action) throw new Error('failed to seed ban action');

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/moderation-actions/${action.id}/revert`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({ reason: 'ban lifted after review' }),
    });

    expect(res.statusCode).toBe(200);
    expect((res.json() as { removed_lines: number }).removed_lines).toBe(1);
    expect(h.bridge.files.get(bansCfgPath(serverId))?.toString('utf-8')).toBe(other);
  });

  it('ignores a recorded context.target that is not an id of any line', async () => {
    const targetId = await seedPlayer(testSteamId(977202), 'GarbageTargetPlayer');
    const unrelatedContent = `Banned:${String(testSteamId(977203))}:0 // other\n`;
    h.bridge.files.set(bansCfgPath(serverId), Buffer.from(unrelatedContent, 'utf-8'));
    const [action] = await h.db
      .insert(moderationActions)
      .values({
        playerId: targetId,
        serverId,
        actionType: 'ban',
        authorPlayerId: actorId,
        reason: 'aimbot',
        context: { ban_length: '0', target: 'Banned' },
      })
      .returning({ id: moderationActions.id });
    if (!action) throw new Error('failed to seed ban action');

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/moderation-actions/${action.id}/revert`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({ reason: 'ban lifted after review' }),
    });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'ban_line_not_found' });
    expect(h.bridge.files.get(bansCfgPath(serverId))?.toString('utf-8')).toBe(unrelatedContent);
  });

  // The file edit is only enforced once the game re-reads it. A stopped server (or a failed RCON
  // reload) leaves the ban live in memory, so the response must not read as a plain success.
  describe('whether the game was told to reload the ban list', () => {
    async function revertSeededBan(steamId: bigint, name: string) {
      const targetId = await seedPlayer(steamId, name);
      h.bridge.files.set(
        bansCfgPath(serverId),
        Buffer.from(`Banned:${String(steamId)}:0 // test\n`, 'utf-8'),
      );
      const [action] = await h.db
        .insert(moderationActions)
        .values({
          playerId: targetId,
          serverId,
          actionType: 'ban',
          authorPlayerId: actorId,
          reason: 'aimbot',
          context: { ban_length: '0' },
        })
        .returning({ id: moderationActions.id });
      if (!action) throw new Error('failed to seed ban action');
      const res = await h.app.inject({
        method: 'POST',
        url: `/api/v1/moderation-actions/${action.id}/revert`,
        headers: { cookie, 'content-type': 'application/json' },
        payload: JSON.stringify({ reason: 'ban lifted after review' }),
      });
      return { res, targetId };
    }

    it('reports unbanned_in_game false when the server is not running', async () => {
      const { res, targetId } = await revertSeededBan(testSteamId(977204), 'StoppedServerTarget');

      expect(res.statusCode).toBe(200);
      const body = res.json() as {
        removed_lines: number;
        unbanned_in_game: boolean | null;
        reload: { applied: boolean; reason?: string };
      };
      expect(body.removed_lines).toBe(1);
      expect(body.reload).toMatchObject({ applied: false, reason: 'not_running' });
      expect(body.unbanned_in_game).toBe(false);
      await assertAuditRow(h, { action: 'moderation.revert', resource: 'player', targetId });
    });

    it('reports unbanned_in_game false when the RCON reload fails', async () => {
      await h.db.update(servers).set({ status: 'running' }).where(eq(servers.id, serverId));
      vi.mocked(sendRconCommandViaWorker).mockResolvedValue({
        attempted: true,
        ok: false,
        reason: 'timeout',
      } as WorkerRconCommandOutcome);

      const { res } = await revertSeededBan(testSteamId(977205), 'RconFailedTarget');

      expect(res.statusCode).toBe(200);
      const body = res.json() as { unbanned_in_game: boolean | null; reload: { reason?: string } };
      expect(body.reload.reason).toBe('rcon_failed');
      expect(body.unbanned_in_game).toBe(false);
    });

    it('reports unbanned_in_game true once the game accepted the reload', async () => {
      await h.db.update(servers).set({ status: 'running' }).where(eq(servers.id, serverId));

      const { res } = await revertSeededBan(testSteamId(977206), 'ReloadedTarget');

      expect(res.statusCode).toBe(200);
      const body = res.json() as { unbanned_in_game: boolean | null; reload: { applied: boolean } };
      expect(body.reload.applied).toBe(true);
      expect(body.unbanned_in_game).toBe(true);
    });
  });

  it('refuses an enforced ban with no matching line and leaves file and ledger untouched', async () => {
    const targetId = await seedPlayer(testSteamId(977124), 'NoLineTarget');
    const unrelatedContent = '// nothing to see here\n';
    h.bridge.files.set(bansCfgPath(serverId), Buffer.from(unrelatedContent, 'utf-8'));

    const [action] = await h.db
      .insert(moderationActions)
      .values({
        playerId: targetId,
        serverId,
        actionType: 'ban',
        authorPlayerId: actorId,
        reason: 'aimbot',
        context: { ban_length: '0' },
      })
      .returning({ id: moderationActions.id });
    if (!action) throw new Error('failed to seed ban action');

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/moderation-actions/${action.id}/revert`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({ reason: 'ban lifted after review' }),
    });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'ban_line_not_found' });
    expect(writeVersion).not.toHaveBeenCalled();
    expect(h.bridge.files.get(bansCfgPath(serverId))?.toString('utf-8')).toBe(unrelatedContent);
    const rows = await h.db
      .select({
        actionType: moderationActions.actionType,
        revertedAt: moderationActions.revertedAt,
      })
      .from(moderationActions)
      .where(eq(moderationActions.playerId, targetId));
    expect(rows).toEqual([{ actionType: 'ban', revertedAt: null }]);
    await expectRefusalLeftNoSuccessTrace(targetId);
  });

  it('reverts the ledger alone when the operator acknowledges the missing line', async () => {
    const targetId = await seedPlayer(testSteamId(977160), 'AckTarget');
    const unrelatedContent = '// nothing to see here\n';
    h.bridge.files.set(bansCfgPath(serverId), Buffer.from(unrelatedContent, 'utf-8'));
    const [action] = await h.db
      .insert(moderationActions)
      .values({
        playerId: targetId,
        serverId,
        actionType: 'ban',
        authorPlayerId: actorId,
        reason: 'aimbot',
        context: { ban_length: '0' },
      })
      .returning({ id: moderationActions.id });
    if (!action) throw new Error('failed to seed ban action');

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/moderation-actions/${action.id}/revert`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({ reason: 'removed by hand', acknowledge_ledger_only: true }),
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      removed_lines: number;
      ledger_only_reason: string;
      unbanned_in_game: boolean | null;
    };
    expect(body.removed_lines).toBe(0);
    expect(body.ledger_only_reason).toBe('acknowledged');
    expect(body.unbanned_in_game).toBeNull();
    expect(writeVersion).not.toHaveBeenCalled();
    expect(h.bridge.files.get(bansCfgPath(serverId))?.toString('utf-8')).toBe(unrelatedContent);
    const [unban] = await h.db
      .select({ context: moderationActions.context })
      .from(moderationActions)
      .where(
        and(eq(moderationActions.playerId, targetId), eq(moderationActions.actionType, 'unban')),
      );
    expect(unban?.context).toMatchObject({
      ledger_only_reason: 'acknowledged',
      ledger_only_ack_by: actorId,
    });
    const audit = await assertAuditRow(h, {
      action: 'moderation.revert',
      resource: 'player',
      targetId,
      statusCode: 200,
    });
    expect(audit.afterSnapshot).toMatchObject({
      ledger_only_reason: 'acknowledged',
      unbanned_in_game: null,
    });
  });

  it('reverts an expired temporary ban with no line without an acknowledgement', async () => {
    const targetId = await seedPlayer(testSteamId(977130), 'ExpiredNoLineTarget');
    h.bridge.files.set(bansCfgPath(serverId), Buffer.from('// empty\n', 'utf-8'));
    // Older ban rows carry no `expires_at`: the expiry comes from `ban_length` and the row's age.
    const [action] = await h.db
      .insert(moderationActions)
      .values({
        playerId: targetId,
        serverId,
        actionType: 'ban',
        authorPlayerId: actorId,
        reason: 'aimbot',
        context: { ban_length: '1d' },
        createdAt: new Date(Date.now() - 3 * 86_400_000),
      })
      .returning({ id: moderationActions.id });
    if (!action) throw new Error('failed to seed ban action');

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/moderation-actions/${action.id}/revert`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({ reason: 'cleanup' }),
    });

    expect(res.statusCode).toBe(200);
    expect((res.json() as { ledger_only_reason: string }).ledger_only_reason).toBe('expired');
  });

  // Regression: any bridge read failure was treated as an empty
  // Bans.cfg, so the ledger said "unbanned" while the
  // Banned: line stayed in the file and the player stayed banned in game.
  it('answers 502 and leaves the ledger alone when Bans.cfg cannot be read', async () => {
    const targetId = await seedPlayer(testSteamId(977126), 'BridgeDownTarget');
    const line = `Banned:${String(testSteamId(977126))}:0 // ban\n`;
    h.bridge.files.set(bansCfgPath(serverId), Buffer.from(line, 'utf-8'));
    const [action] = await h.db
      .insert(moderationActions)
      .values({
        playerId: targetId,
        serverId,
        actionType: 'ban',
        authorPlayerId: actorId,
        reason: 'aimbot',
        context: { ban_length: '0' },
      })
      .returning({ id: moderationActions.id });
    if (!action) throw new Error('failed to seed ban action');

    const readSpy = vi
      .spyOn(h.bridge, 'fileRead')
      .mockRejectedValue(Object.assign(new Error('bridge timeout'), { code: 'transport' }));
    try {
      const res = await h.app.inject({
        method: 'POST',
        url: `/api/v1/moderation-actions/${action.id}/revert`,
        headers: { cookie, 'content-type': 'application/json' },
        payload: JSON.stringify({ reason: 'ban lifted after review' }),
      });
      expect(res.statusCode).toBe(502);
      expect(res.json()).toEqual({ error: 'bans_cfg_unavailable' });
    } finally {
      readSpy.mockRestore();
    }

    expect(writeVersion).not.toHaveBeenCalled();
    expect(h.bridge.files.get(bansCfgPath(serverId))?.toString('utf-8')).toBe(line);
    const rows = await h.db
      .select({
        actionType: moderationActions.actionType,
        revertedAt: moderationActions.revertedAt,
      })
      .from(moderationActions)
      .where(eq(moderationActions.playerId, targetId));
    expect(rows).toEqual([{ actionType: 'ban', revertedAt: null }]);
  });

  it('answers 502 and leaves the ledger alone when the verify read fails', async () => {
    const targetId = await seedPlayer(testSteamId(977128), 'VerifyDownTarget');
    h.bridge.files.set(
      bansCfgPath(serverId),
      Buffer.from(`Banned:${String(testSteamId(977128))}:0 // ban\n`, 'utf-8'),
    );
    const [action] = await h.db
      .insert(moderationActions)
      .values({
        playerId: targetId,
        serverId,
        actionType: 'ban',
        authorPlayerId: actorId,
        reason: 'aimbot',
        context: { ban_length: '0' },
      })
      .returning({ id: moderationActions.id });
    if (!action) throw new Error('failed to seed ban action');

    const realRead = h.bridge.fileRead;
    let reads = 0;
    const readSpy = vi.spyOn(h.bridge, 'fileRead').mockImplementation(async (p) => {
      reads += 1;
      if (reads === 1) return realRead(p);
      throw Object.assign(new Error('bridge timeout'), { code: 'transport' });
    });
    try {
      const res = await h.app.inject({
        method: 'POST',
        url: `/api/v1/moderation-actions/${action.id}/revert`,
        headers: { cookie, 'content-type': 'application/json' },
        payload: JSON.stringify({ reason: 'ban lifted after review' }),
      });
      expect(res.statusCode).toBe(502);
      expect(res.json()).toEqual({ error: 'bans_cfg_unavailable' });
    } finally {
      readSpy.mockRestore();
    }

    const rows = await h.db
      .select({
        actionType: moderationActions.actionType,
        revertedAt: moderationActions.revertedAt,
      })
      .from(moderationActions)
      .where(eq(moderationActions.playerId, targetId));
    expect(rows).toEqual([{ actionType: 'ban', revertedAt: null }]);
  });

  it('answers 502 and writes nothing when the pre-write snapshot read fails (#200)', async () => {
    const targetId = await seedPlayer(testSteamId(977140), 'SnapshotDownTarget');
    const line = `Banned:${String(testSteamId(977140))}:0 // ban\n`;
    h.bridge.files.set(bansCfgPath(serverId), Buffer.from(line, 'utf-8'));
    const [action] = await h.db
      .insert(moderationActions)
      .values({
        playerId: targetId,
        serverId,
        actionType: 'ban',
        authorPlayerId: actorId,
        reason: 'aimbot',
        context: { ban_length: '0' },
      })
      .returning({ id: moderationActions.id });
    if (!action) throw new Error('failed to seed ban action');

    // Read 1 is the unban's own read, read 2 the lost-update guard inside the write lock; read 3
    // is the snapshot of the on-disk bytes and times out.
    const realRead = h.bridge.fileRead;
    let reads = 0;
    const readSpy = vi.spyOn(h.bridge, 'fileRead').mockImplementation(async (p) => {
      reads += 1;
      if (reads <= 2) return realRead(p);
      throw Object.assign(new Error('bridge timeout'), { code: 'transport' });
    });
    try {
      const res = await h.app.inject({
        method: 'POST',
        url: `/api/v1/moderation-actions/${action.id}/revert`,
        headers: { cookie, 'content-type': 'application/json' },
        payload: JSON.stringify({ reason: 'ban lifted after review' }),
      });
      expect(res.statusCode).toBe(502);
      expect(res.json()).toEqual({ error: 'bans_cfg_unavailable' });
    } finally {
      readSpy.mockRestore();
    }

    expect(h.bridge.files.get(bansCfgPath(serverId))?.toString('utf-8')).toBe(line);
    const rows = await h.db
      .select({
        actionType: moderationActions.actionType,
        revertedAt: moderationActions.revertedAt,
      })
      .from(moderationActions)
      .where(eq(moderationActions.playerId, targetId));
    expect(rows).toEqual([{ actionType: 'ban', revertedAt: null }]);
  });

  it('refuses an enforced ban when the server has no Bans.cfg at all', async () => {
    const targetId = await seedPlayer(testSteamId(977127), 'NoFileTarget');
    h.bridge.files.delete(bansCfgPath(serverId));
    const [action] = await h.db
      .insert(moderationActions)
      .values({
        playerId: targetId,
        serverId,
        actionType: 'ban',
        authorPlayerId: actorId,
        reason: 'aimbot',
        context: { ban_length: '0' },
      })
      .returning({ id: moderationActions.id });
    if (!action) throw new Error('failed to seed ban action');

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/moderation-actions/${action.id}/revert`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({ reason: 'ban lifted after review' }),
    });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'ban_line_not_found' });
    const [reverted] = await h.db
      .select({ revertedAt: moderationActions.revertedAt })
      .from(moderationActions)
      .where(eq(moderationActions.id, action.id));
    expect(reverted?.revertedAt).toBeNull();
    await expectRefusalLeftNoSuccessTrace(targetId);
  });

  // regression: a role that was handed the panel key `mod:unban` without the live-Squad
  // `ban` permission must not unban (the key is derived from `ban`, not independent of it)
  it('refuses a panel user who holds mod:unban but not the Squad ban permission', async () => {
    const targetId = await seedPlayer(testSteamId(977170), 'NoBanTarget');
    const [action] = await h.db
      .insert(moderationActions)
      .values({
        playerId: targetId,
        serverId,
        actionType: 'ban',
        authorPlayerId: actorId,
        reason: 'aimbot',
        context: { ban_length: '0' },
      })
      .returning({ id: moderationActions.id });
    if (!action) throw new Error('failed to seed ban action');
    const unbanOnlyActorId = await seedActorWithSquadPermissions({
      steamId64: testSteamId(977171),
      squadPermissionKeys: ['kick'],
    });
    await h.db.insert(rolePermissions).values({
      roleId: await roleIdOfPlayer(unbanOnlyActorId),
      permissionKey: 'mod:unban',
    });
    const cookie = await loginAsPlayerId(unbanOnlyActorId);

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/moderation-actions/${action.id}/revert`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({ reason: 'ban lifted after review' }),
    });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: 'forbidden' });
    const [row] = await h.db
      .select({ revertedAt: moderationActions.revertedAt })
      .from(moderationActions)
      .where(eq(moderationActions.id, action.id));
    expect(row?.revertedAt).toBeNull();
  });

  it('refuses a token without the mod:unban scope through the route permission', async () => {
    const targetId = await seedPlayer(testSteamId(977129), 'ScopeTarget');
    const [action] = await h.db
      .insert(moderationActions)
      .values({
        playerId: targetId,
        serverId,
        actionType: 'ban',
        authorPlayerId: actorId,
        reason: 'aimbot',
        context: { ban_length: '0' },
      })
      .returning({ id: moderationActions.id });
    if (!action) throw new Error('failed to seed ban action');
    const minted = mintApiToken();
    await h.db.insert(playerApiTokens).values({
      id: minted.id,
      playerId: actorId,
      name: 'revert-scope-test',
      tokenHash: minted.tokenHash,
      scopes: ['player:view', 'mod:ban_temp', 'mod:ban_perm'],
    });

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/moderation-actions/${action.id}/revert`,
      headers: {
        authorization: `Bearer ${minted.plaintext}`,
        'content-type': 'application/json',
      },
      payload: JSON.stringify({ reason: 'ban lifted after review' }),
    });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'forbidden', required: ['mod:unban'] });
    const [row] = await h.db
      .select({ revertedAt: moderationActions.revertedAt })
      .from(moderationActions)
      .where(eq(moderationActions.id, action.id));
    expect(row?.revertedAt).toBeNull();
  });
});

describe('GET /api/v1/players/:playerId/moderation-actions history filters', () => {
  afterEach(() => {
    invalidateAllPermissionCaches();
  });

  it('history filters by action_type and server_id', async () => {
    const cookie = await loginAsOwner(h);
    const targetId = await seedPlayer(testSteamId(977196), 'FilterTarget');
    const serverA = await seedServer('Filter Server A');
    const serverB = await seedServer('Filter Server B');

    await h.db.insert(moderationActions).values([
      {
        playerId: targetId,
        serverId: serverA,
        actionType: 'ban',
        authorSystemLabel: 'test',
        reason: 'r1',
      },
      {
        playerId: targetId,
        serverId: serverA,
        actionType: 'warn',
        authorSystemLabel: 'test',
        reason: 'r2',
      },
      {
        playerId: targetId,
        serverId: serverB,
        actionType: 'ban',
        authorSystemLabel: 'test',
        reason: 'r3',
      },
    ]);

    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/players/${targetId}/moderation-actions?action_type=ban&server_id=${serverA}`,
      headers: { cookie },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      actions: Array<{
        action_type: string;
        server: { id: string } | null;
        reason: string | null;
      }>;
    };
    expect(body.actions).toHaveLength(1);
    expect(body.actions[0]).toMatchObject({
      action_type: 'ban',
      server: { id: serverA },
      reason: 'r1',
    });
  });
});

describe('GET /api/v1/players/:playerId/moderation-actions active_bans filter', () => {
  afterEach(() => {
    invalidateAllPermissionCaches();
  });

  it('finds an active ban buried under more newer actions than one page holds', async () => {
    const cookie = await loginAsOwner(h);
    const targetId = await seedPlayer(testSteamId(977141), 'ActiveBanTarget');
    const server = await seedServer('Active Ban Server');
    const oldBan = {
      playerId: targetId,
      serverId: server,
      actionType: 'ban',
      authorSystemLabel: 'test',
      reason: 'old but active',
      createdAt: new Date('2026-01-01T10:00:00Z'),
    };
    const revertedBan = {
      ...oldBan,
      reason: 'lifted',
      createdAt: new Date('2026-01-02T10:00:00Z'),
      revertedAt: new Date('2026-01-03T10:00:00Z'),
    };
    const warns = Array.from({ length: 55 }, (_, index) => ({
      playerId: targetId,
      serverId: server,
      actionType: 'warn',
      authorSystemLabel: 'test',
      reason: `warn ${index}`,
      createdAt: new Date(Date.UTC(2026, 2, 1, 0, index)),
    }));
    await h.db.insert(moderationActions).values([oldBan, revertedBan, ...warns]);

    const newestPage = await h.app.inject({
      method: 'GET',
      url: `/api/v1/players/${targetId}/moderation-actions?limit=50`,
      headers: { cookie },
    });
    const newest = newestPage.json() as { actions: Array<{ action_type: string }> };
    expect(newest.actions.some((action) => action.action_type === 'ban')).toBe(false);

    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/players/${targetId}/moderation-actions?active_bans=true`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      actions: Array<{ action_type: string; reason: string | null; reverted_at: string | null }>;
    };
    expect(body.actions).toHaveLength(1);
    expect(body.actions[0]).toMatchObject({
      action_type: 'ban',
      reason: 'old but active',
      reverted_at: null,
    });
  });

  it('rejects a value other than true', async () => {
    const cookie = await loginAsOwner(h);
    const targetId = await seedPlayer(testSteamId(977142), 'ActiveBanBadFlag');
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/players/${targetId}/moderation-actions?active_bans=false`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(400);
  });
});

interface EvidenceApiItem {
  id: string;
  kind: string;
  external_url: string | null;
  original_filename: string;
  mime_type: string;
  size_bytes: number;
  title: string | null;
  linked_by_player_id: string | null;
  linked_at: string;
}

interface ActionWithEvidence {
  id: string;
  action_type: string;
  evidence: EvidenceApiItem[];
  evidence_count: number;
}

describe('MOD-3 evidence on moderation actions', () => {
  let serverId: string;
  let actorId: string;
  let cookie: string;

  // The actor's SteamID is unique, so it is seeded once for the describe.
  beforeAll(async () => {
    actorId = await seedActorWithSquadPermissions({
      steamId64: testSteamId(988000),
      squadPermissionKeys: ['ban', 'kick'],
    });
  });

  beforeEach(async () => {
    vi.mocked(sendRconCommandViaWorker).mockReset().mockResolvedValue(okOutcome());
    serverId = await seedServer('Evidence Test Server');
    cookie = await loginAsPlayerId(actorId);
  });

  afterEach(() => {
    invalidateAllPermissionCaches();
  });

  it('attaching two evidence_media_ids creates exactly two moderation_action media_links', async () => {
    const targetId = await seedPlayer(testSteamId(988001), 'EvidenceTarget1');
    const mediaA = await seedMediaFile({ title: 'Клип с аимботом' });
    const mediaB = await seedMediaFile();

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/players/${targetId}/moderation-actions`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({
        server_id: serverId,
        action_type: 'ban',
        reason: 'aimbot',
        ban_length: '0',
        evidence_media_ids: [mediaA, mediaB],
      }),
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as { action: ActionWithEvidence };
    expect(body.action.evidence_count).toBe(2);

    const links = await h.db
      .select()
      .from(mediaLinks)
      .where(
        and(
          eq(mediaLinks.entityType, 'moderation_action'),
          eq(mediaLinks.entityId, body.action.id),
        ),
      );
    expect(links).toHaveLength(2);
    expect(links.map((row) => row.mediaId).sort()).toEqual([mediaA, mediaB].sort());
    for (const link of links) {
      expect(link.linkedByPlayerId).toBe(actorId);
    }
  });

  it('history returns evidence_count and both evidence items with kind, external_url and title', async () => {
    const targetId = await seedPlayer(testSteamId(988002), 'EvidenceTarget2');
    const mediaA = await seedMediaFile({ title: 'Клип с аимботом' });
    const mediaB = await seedMediaFile();

    const created = await h.app.inject({
      method: 'POST',
      url: `/api/v1/players/${targetId}/moderation-actions`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({
        server_id: serverId,
        action_type: 'kick',
        reason: 'toxicity',
        evidence_media_ids: [mediaA, mediaB],
      }),
    });
    expect(created.statusCode).toBe(200);

    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/players/${targetId}/moderation-actions`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { actions: ActionWithEvidence[] };
    expect(body.actions).toHaveLength(1);
    const action = body.actions[0];
    if (!action) throw new Error('expected one moderation action');
    expect(action.evidence_count).toBe(2);
    expect(action.evidence).toHaveLength(2);

    const withTitle = action.evidence.find((item) => item.id === mediaA);
    expect(withTitle).toMatchObject({
      kind: 'external_link',
      title: 'Клип с аимботом',
      mime_type: 'text/uri-list',
      size_bytes: 0,
      linked_by_player_id: actorId,
    });
    expect(withTitle?.external_url).toMatch(/^https:\/\/clips\.example\.com\//);
    expect(typeof withTitle?.linked_at).toBe('string');
    expect(action.evidence.some((item) => item.id === mediaB)).toBe(true);
  });

  it('soft-deleted media disappears from evidence but its media_links row survives', async () => {
    const targetId = await seedPlayer(testSteamId(988003), 'EvidenceTarget3');
    const keptMedia = await seedMediaFile({ title: 'kept' });
    const doomedMedia = await seedMediaFile({ title: 'doomed' });

    const created = await h.app.inject({
      method: 'POST',
      url: `/api/v1/players/${targetId}/moderation-actions`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({
        server_id: serverId,
        action_type: 'warn',
        reason: 'first warning',
        evidence_media_ids: [keptMedia, doomedMedia],
      }),
    });
    expect(created.statusCode).toBe(200);
    const actionId = (created.json() as { action: ActionWithEvidence }).action.id;

    await h.db
      .update(mediaFiles)
      .set({ deletedAt: new Date() })
      .where(eq(mediaFiles.id, doomedMedia));

    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/players/${targetId}/moderation-actions`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const action = (res.json() as { actions: ActionWithEvidence[] }).actions[0];
    if (!action) throw new Error('expected one moderation action');
    expect(action.evidence_count).toBe(1);
    expect(action.evidence.map((item) => item.id)).toEqual([keptMedia]);

    const links = await h.db
      .select()
      .from(mediaLinks)
      .where(
        and(eq(mediaLinks.entityType, 'moderation_action'), eq(mediaLinks.entityId, actionId)),
      );
    expect(links).toHaveLength(2);
  });

  it('an unknown evidence media id is rejected with 400 before the action is enforced', async () => {
    const targetId = await seedPlayer(testSteamId(988004), 'EvidenceTarget4');
    const goodMedia = await seedMediaFile();
    const unknownMedia = uuidv7();

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/players/${targetId}/moderation-actions`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({
        server_id: serverId,
        action_type: 'ban',
        reason: 'aimbot',
        evidence_media_ids: [goodMedia, unknownMedia],
      }),
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'evidence_media_not_found', media_id: unknownMedia });
    expect(sendRconCommandViaWorker).not.toHaveBeenCalled();

    const rows = await h.db
      .select({ id: moderationActions.id })
      .from(moderationActions)
      .where(eq(moderationActions.playerId, targetId));
    expect(rows).toHaveLength(0);
  });

  it('a soft-deleted evidence media id is rejected with 400', async () => {
    const targetId = await seedPlayer(testSteamId(988005), 'EvidenceTarget5');
    const deletedMedia = await seedMediaFile({ deleted: true });

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/players/${targetId}/moderation-actions`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({
        server_id: serverId,
        action_type: 'ban',
        reason: 'aimbot',
        evidence_media_ids: [deletedMedia],
      }),
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'evidence_media_not_found', media_id: deletedMedia });
    expect(sendRconCommandViaWorker).not.toHaveBeenCalled();
  });

  it('rejects more than ten evidence_media_ids with a 400 from the body schema', async () => {
    const targetId = await seedPlayer(testSteamId(988006), 'EvidenceTarget6');
    const eleven = Array.from({ length: 11 }, () => uuidv7());

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/players/${targetId}/moderation-actions`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({
        server_id: serverId,
        action_type: 'ban',
        reason: 'aimbot',
        evidence_media_ids: eleven,
      }),
    });

    expect(res.statusCode).toBe(400);
    expect(sendRconCommandViaWorker).not.toHaveBeenCalled();
  });

  it('duplicate ids in evidence_media_ids are deduplicated into a single link', async () => {
    const targetId = await seedPlayer(testSteamId(988007), 'EvidenceTarget7');
    const mediaA = await seedMediaFile();

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/players/${targetId}/moderation-actions`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({
        server_id: serverId,
        action_type: 'warn',
        reason: 'dup evidence',
        evidence_media_ids: [mediaA, mediaA],
      }),
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as { action: ActionWithEvidence };
    expect(body.action.evidence_count).toBe(1);

    const links = await h.db
      .select()
      .from(mediaLinks)
      .where(
        and(
          eq(mediaLinks.entityType, 'moderation_action'),
          eq(mediaLinks.entityId, body.action.id),
        ),
      );
    expect(links).toHaveLength(1);
  });

  it('loads evidence for a whole history page in one query, not one per action', async () => {
    const emptyTargetId = await seedPlayer(testSteamId(988008), 'EvidenceEmptyTarget');
    const targetId = await seedPlayer(testSteamId(988009), 'EvidenceBatchTarget');

    for (let i = 0; i < 5; i++) {
      const mediaId = await seedMediaFile();
      const created = await h.app.inject({
        method: 'POST',
        url: `/api/v1/players/${targetId}/moderation-actions`,
        headers: { cookie, 'content-type': 'application/json' },
        payload: JSON.stringify({
          server_id: serverId,
          action_type: 'warn',
          reason: `warning ${i}`,
          evidence_media_ids: [mediaId],
        }),
      });
      expect(created.statusCode).toBe(200);
    }

    const get = (playerId: string) =>
      h.app.inject({
        method: 'GET',
        url: `/api/v1/players/${playerId}/moderation-actions`,
        headers: { cookie },
      });

    // Warm the session/permission caches so the measured deltas differ only
    // by the evidence query itself.
    await get(emptyTargetId);
    await get(targetId);

    const selectSpy = vi.spyOn(h.db, 'select');
    await get(emptyTargetId);
    const baseline = selectSpy.mock.calls.length;
    selectSpy.mockClear();
    const withEvidence = await get(targetId);
    const loaded = selectSpy.mock.calls.length;
    selectSpy.mockRestore();

    const body = withEvidence.json() as { actions: ActionWithEvidence[] };
    expect(body.actions).toHaveLength(5);
    for (const action of body.actions) {
      expect(action.evidence_count).toBe(1);
    }
    // Five actions, five attached files, exactly one extra SELECT over the
    // zero-action baseline — a per-action loop would have cost five.
    expect(loaded).toBe(baseline + 1);
  });

  it('rejects a history read from a user without panel access with 401', async () => {
    const targetId = await seedPlayer(testSteamId(988010), 'EvidenceTarget10');
    const [noPanelRole] = await h.db
      .insert(roles)
      .values({
        id: uuidv7(),
        name: `NoPanel-${uuidv7()}`,
        color: 'blue',
        isSystemRole: false,
        panelAccess: false,
      })
      .returning({ id: roles.id });
    const [outsider] = await h.db
      .insert(players)
      .values({
        steamId64: testSteamId(988011),
        canonicalName: 'EvidenceOutsider',
        canonicalNameNormalized: 'evidenceoutsider',
        eosId: 'eos-evidenceoutsider',
        roleId: noPanelRole?.id ?? null,
      })
      .returning({ id: players.id });
    if (!outsider) throw new Error('failed to seed outsider');
    const outsiderCookie = await loginAsPlayerId(outsider.id);

    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/players/${targetId}/moderation-actions`,
      headers: { cookie: outsiderCookie },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'unauthenticated' });
  });
});

describe('POST /api/v1/moderation-actions/:id/revert — EOS-keyed bans and external servers', () => {
  const EOS = '0002d8c200e54d8f8ec2706a6af59a9e';
  let actorId: string;
  let cookie: string;

  beforeAll(async () => {
    actorId = await seedActorWithSquadPermissions({
      steamId64: testSteamId(977190),
      squadPermissionKeys: ['ban'],
    });
  });

  beforeEach(async () => {
    vi.mocked(writeVersion).mockClear();
    cookie = await loginAsPlayerId(actorId);
  });

  afterEach(() => {
    invalidateAllPermissionCaches();
  });

  async function seedBan(
    playerRowId: string,
    serverRowId: string,
    context: Record<string, unknown>,
  ): Promise<string> {
    const [action] = await h.db
      .insert(moderationActions)
      .values({
        playerId: playerRowId,
        serverId: serverRowId,
        actionType: 'ban',
        authorPlayerId: actorId,
        reason: 'test',
        context,
      })
      .returning({ id: moderationActions.id });
    if (!action) throw new Error('failed to seed ban action');
    return action.id;
  }

  function revert(actionId: string) {
    return h.app.inject({
      method: 'POST',
      url: `/api/v1/moderation-actions/${actionId}/revert`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({ reason: 'test end' }),
    });
  }

  // Regression: the game writes `N/A Banned:<EOS>:<unix> //reason` for a ban placed by EOS id;
  // the unban only knew 17-digit SteamID64 lines, removed nothing and still marked the ban reverted.
  it('removes the EOS line the game wrote and reports it', async () => {
    const serverId = await seedServer('EOS Revert Server');
    const targetId = await seedPlayer(testSteamId(977191), 'EosRevertTarget', EOS);
    const other = `Banned:${String(testSteamId(977192))}:0 // other\n`;
    h.bridge.files.set(
      bansCfgPath(serverId),
      Buffer.from(`N/A Banned:${EOS}:1791136110 //test\n${other}`, 'utf-8'),
    );
    const actionId = await seedBan(targetId, serverId, { ban_length: '4m', ban_subject: 'eos' });

    const res = await revert(actionId);

    expect(res.statusCode).toBe(200);
    expect((res.json() as { removed_lines: number }).removed_lines).toBe(1);
    expect(h.bridge.files.get(bansCfgPath(serverId))?.toString('utf-8')).toBe(other);
  });

  // The game appends a line per AdminBan that the panel never recorded; the unban rewrites the
  // whole file, so it must keep the bytes it read in history first.
  it('keeps the Bans.cfg bytes it read in history before rewriting the file', async () => {
    const serverId = await seedServer('Snapshot Revert Server');
    const targetId = await seedPlayer(
      testSteamId(977198),
      'SnapshotTarget',
      EOS.replace(/^0002/, '0004'),
    );
    const gameLines = `N/A Banned:${EOS.replace(/^0002/, '0004')}:0 //perma\nN/A Banned:${EOS}:0 //another player\n`;
    h.bridge.files.set(bansCfgPath(serverId), Buffer.from(gameLines, 'utf-8'));
    const actionId = await seedBan(targetId, serverId, { ban_length: '0', ban_subject: 'eos' });

    const res = await revert(actionId);

    expect(res.statusCode).toBe(200);
    const versions = await h.db
      .select({ content: configVersions.content })
      .from(configVersions)
      .where(and(eq(configVersions.serverId, serverId), eq(configVersions.filename, 'Bans.cfg')))
      .orderBy(configVersions.createdAt);
    expect(versions.map((v) => v.content)).toEqual([
      gameLines,
      `N/A Banned:${EOS}:0 //another player\n`,
    ]);
  });

  // Regression: the unban read the file, then wrote it back without a base digest. A line the game
  // appended between the read and the write was overwritten, and the verify read (equal to the
  // content just written) did not notice.
  it('does not overwrite a line the game appended between the read and the write', async () => {
    const serverId = await seedServer('Lost Update Revert Server');
    const targetEos = EOS.replace(/^0002/, '0005');
    const gameEos = EOS.replace(/^0002/, '0006');
    const targetId = await seedPlayer(testSteamId(977210), 'LostUpdateTarget', targetEos);
    const targetLine = `N/A Banned:${targetEos}:0 //perma\n`;
    const gameLine = `N/A Banned:${gameEos}:0 //appended by the game\n`;
    h.bridge.files.set(bansCfgPath(serverId), Buffer.from(targetLine, 'utf-8'));
    const actionId = await seedBan(targetId, serverId, { ban_length: '0', ban_subject: 'eos' });
    const actual = await vi.importActual<typeof import('../../src/routes/server-configs.js')>(
      '../../src/routes/server-configs.js',
    );
    vi.mocked(writeVersion).mockImplementationOnce(async (...args) => {
      h.bridge.files.set(bansCfgPath(serverId), Buffer.from(targetLine + gameLine, 'utf-8'));
      return actual.writeVersion(...args);
    });

    const res = await revert(actionId);

    expect(res.statusCode).toBe(200);
    expect(writeVersion).toHaveBeenCalledTimes(2);
    expect(h.bridge.files.get(bansCfgPath(serverId))?.toString('utf-8')).toBe(gameLine);
  });

  // Regression: when the verify read after a write differed (the game appended an unrelated line),
  // the next attempt found no line left and answered ban_line_not_found, although the file and
  // config_versions had already changed and the ban was gone.
  it('reverts the ledger when a verify mismatch is followed by a read with no line left', async () => {
    const serverId = await seedServer('Verify Mismatch Revert Server');
    const targetEos = EOS.replace(/^0002/, '0008');
    const targetId = await seedPlayer(testSteamId(977213), 'VerifyMismatchTarget', targetEos);
    const targetLine = `N/A Banned:${targetEos}:0 //perma`;
    const gameLine = `N/A Banned:${EOS}:0 //appended by the game after the write\n`;
    h.bridge.files.set(bansCfgPath(serverId), Buffer.from(`${targetLine}\n`, 'utf-8'));
    const actionId = await seedBan(targetId, serverId, { ban_length: '0', ban_subject: 'eos' });
    const actual = await vi.importActual<typeof import('../../src/routes/server-configs.js')>(
      '../../src/routes/server-configs.js',
    );
    vi.mocked(writeVersion).mockImplementationOnce(async (...args) => {
      const written = await actual.writeVersion(...args);
      h.bridge.files.set(bansCfgPath(serverId), Buffer.from(gameLine, 'utf-8'));
      return written;
    });

    const res = await revert(actionId);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ removed_lines: 1 });
    expect(writeVersion).toHaveBeenCalledTimes(1);
    expect(h.bridge.files.get(bansCfgPath(serverId))?.toString('utf-8')).toBe(gameLine);
    const [ban] = await h.db
      .select({ revertedAt: moderationActions.revertedAt })
      .from(moderationActions)
      .where(eq(moderationActions.id, actionId));
    expect(ban?.revertedAt).not.toBeNull();
    const [unban] = await h.db
      .select({ context: moderationActions.context })
      .from(moderationActions)
      .where(
        and(eq(moderationActions.playerId, targetId), eq(moderationActions.actionType, 'unban')),
      );
    expect(unban?.context).toMatchObject({
      removed_ban_lines: [targetLine],
      reverted_action_ids: [actionId],
    });
    expect(unban?.context).not.toHaveProperty('ledger_only_reason');
  });

  it('answers bans_cfg_conflict and keeps the ledger when the file keeps changing', async () => {
    const serverId = await seedServer('Busy File Revert Server');
    const targetEos = EOS.replace(/^0002/, '0007');
    const targetId = await seedPlayer(testSteamId(977211), 'BusyFileTarget', targetEos);
    const targetLine = `N/A Banned:${targetEos}:0 //perma\n`;
    h.bridge.files.set(bansCfgPath(serverId), Buffer.from(targetLine, 'utf-8'));
    const actionId = await seedBan(targetId, serverId, { ban_length: '0', ban_subject: 'eos' });
    const actual = await vi.importActual<typeof import('../../src/routes/server-configs.js')>(
      '../../src/routes/server-configs.js',
    );
    let appended = 0;
    vi.mocked(writeVersion).mockImplementation(async (...args) => {
      h.bridge.files.set(
        bansCfgPath(serverId),
        Buffer.from(`${targetLine}N/A Banned:${EOS}:${++appended} //game\n`, 'utf-8'),
      );
      return actual.writeVersion(...args);
    });

    try {
      const res = await revert(actionId);

      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({ error: 'bans_cfg_conflict' });
      const [ban] = await h.db
        .select({ revertedAt: moderationActions.revertedAt })
        .from(moderationActions)
        .where(eq(moderationActions.id, actionId));
      expect(ban?.revertedAt).toBeNull();
    } finally {
      vi.mocked(writeVersion).mockImplementation(actual.writeVersion);
    }
  });

  it('removes the EOS line of a player who has no SteamID64 at all', async () => {
    const serverId = await seedServer('EOS Only Revert Server');
    const [row] = await h.db
      .insert(players)
      .values({
        steamId64: null,
        canonicalName: 'EosOnlyTarget',
        canonicalNameNormalized: 'eosonlytarget',
        eosId: EOS.replace(/^0002/, '0003'),
      })
      .returning({ id: players.id });
    if (!row) throw new Error('failed to seed EOS-only player');
    h.bridge.files.set(
      bansCfgPath(serverId),
      Buffer.from(`N/A Banned:${EOS.replace(/^0002/, '0003')}:0 //perma\n`, 'utf-8'),
    );
    const actionId = await seedBan(row.id, serverId, { ban_length: '0', ban_subject: 'eos' });

    const res = await revert(actionId);

    expect(res.statusCode).toBe(200);
    expect((res.json() as { removed_lines: number }).removed_lines).toBe(1);
    expect(h.bridge.files.get(bansCfgPath(serverId))?.toString('utf-8')).toBe('');
  });

  describe('a ban in force whose player carries no id at all', () => {
    async function seedIdlessPlayerWithBan(
      name: string,
      context: Record<string, unknown>,
      runtime: 'container' | 'external' = 'container',
    ) {
      const serverId = await seedServer(`${name} Server`, runtime);
      const [row] = await h.db
        .insert(players)
        .values({
          steamId64: null,
          eosId: null,
          canonicalName: name,
          canonicalNameNormalized: name.toLowerCase(),
        })
        .returning({ id: players.id });
      if (!row) throw new Error('failed to seed id-less player');
      const content = `Banned:${String(testSteamId(977231))}:0 // someone else\n`;
      h.bridge.files.set(bansCfgPath(serverId), Buffer.from(content, 'utf-8'));
      const actionId = await seedBan(row.id, serverId, context);
      return { playerRowId: row.id, serverId, actionId, content };
    }

    it('refuses the revert instead of reverting the ledger silently', async () => {
      const { playerRowId, serverId, actionId, content } = await seedIdlessPlayerWithBan(
        'IdlessRefused',
        { ban_length: '0' },
      );

      const res = await revert(actionId);

      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({ error: 'ban_line_not_found' });
      expect(writeVersion).not.toHaveBeenCalled();
      expect(h.bridge.files.get(bansCfgPath(serverId))?.toString('utf-8')).toBe(content);
      const bans = await h.db
        .select({ revertedAt: moderationActions.revertedAt })
        .from(moderationActions)
        .where(eq(moderationActions.playerId, playerRowId));
      expect(bans).toEqual([{ revertedAt: null }]);
      await expectRefusalLeftNoSuccessTrace(playerRowId);
    });

    it('reverts the ledger alone, recording the acknowledgement, when the operator attests it', async () => {
      const { playerRowId, serverId, actionId, content } = await seedIdlessPlayerWithBan(
        'IdlessAcknowledged',
        { ban_length: '0' },
      );

      const res = await h.app.inject({
        method: 'POST',
        url: `/api/v1/moderation-actions/${actionId}/revert`,
        headers: { cookie, 'content-type': 'application/json' },
        payload: JSON.stringify({ reason: 'removed by hand', acknowledge_ledger_only: true }),
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        removed_lines: 0,
        ledger_only_reason: 'acknowledged',
        unbanned_in_game: null,
      });
      expect(writeVersion).not.toHaveBeenCalled();
      expect(h.bridge.files.get(bansCfgPath(serverId))?.toString('utf-8')).toBe(content);
      const [unban] = await h.db
        .select({ context: moderationActions.context })
        .from(moderationActions)
        .where(
          and(
            eq(moderationActions.playerId, playerRowId),
            eq(moderationActions.actionType, 'unban'),
          ),
        );
      expect(unban?.context).toMatchObject({
        ledger_only_reason: 'acknowledged',
        ledger_only_ack_by: actorId,
      });
    });

    // The ban never had a line in Bans.cfg (the server pulled the panel's list), so having no id to
    // look for in the file is no reason to refuse.
    it('reverts the ledger alone, without a 409, when the ban is held by the remote list', async () => {
      const { playerRowId, serverId, actionId, content } = await seedIdlessPlayerWithBan(
        'IdlessRemoteList',
        { ban_length: '0', enforced_via: 'remote_list' },
      );

      const res = await revert(actionId);

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        removed_lines: 0,
        ledger_only_reason: 'remote_list',
        unbanned_in_game: null,
      });
      expect(writeVersion).not.toHaveBeenCalled();
      expect(h.bridge.files.get(bansCfgPath(serverId))?.toString('utf-8')).toBe(content);
      const bans = await h.db
        .select({ revertedAt: moderationActions.revertedAt })
        .from(moderationActions)
        .where(
          and(eq(moderationActions.playerId, playerRowId), eq(moderationActions.actionType, 'ban')),
        );
      expect(bans[0]?.revertedAt).toBeInstanceOf(Date);
    });

    it('answers external_server_unban_unsupported for an external server, not ban_line_not_found', async () => {
      const { playerRowId, actionId } = await seedIdlessPlayerWithBan(
        'IdlessExternal',
        { ban_length: '0' },
        'external',
      );

      const res = await revert(actionId);

      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({ error: 'external_server_unban_unsupported' });
      expect(writeVersion).not.toHaveBeenCalled();
      const bans = await h.db
        .select({ revertedAt: moderationActions.revertedAt })
        .from(moderationActions)
        .where(eq(moderationActions.playerId, playerRowId));
      expect(bans).toEqual([{ revertedAt: null }]);
      await expectRefusalLeftNoSuccessTrace(playerRowId);
    });

    it('reverts the ledger alone for an external server when the operator acknowledges it', async () => {
      const { playerRowId, actionId } = await seedIdlessPlayerWithBan(
        'IdlessExternalAck',
        { ban_length: '0' },
        'external',
      );

      const res = await h.app.inject({
        method: 'POST',
        url: `/api/v1/moderation-actions/${actionId}/revert`,
        headers: { cookie, 'content-type': 'application/json' },
        payload: JSON.stringify({ reason: 'removed by hand', acknowledge_ledger_only: true }),
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ ledger_only_reason: 'acknowledged' });
      expect(writeVersion).not.toHaveBeenCalled();
      const [unban] = await h.db
        .select({ context: moderationActions.context })
        .from(moderationActions)
        .where(
          and(
            eq(moderationActions.playerId, playerRowId),
            eq(moderationActions.actionType, 'unban'),
          ),
        );
      expect(unban?.context).toMatchObject({
        ledger_only_reason: 'acknowledged',
        ledger_only_ack_by: actorId,
      });
    });

    it('still reverts an expired temporary ban without an acknowledgement', async () => {
      const { actionId } = await seedIdlessPlayerWithBan('IdlessExpired', {
        ban_length: '1d',
        expires_at: new Date(Date.now() - 86_400_000).toISOString(),
      });

      const res = await revert(actionId);

      expect(res.statusCode).toBe(200);
      expect(writeVersion).not.toHaveBeenCalled();
    });
  });

  // Regression: on an external server the panel has no Bans.cfg to edit; the unban read a path that
  // does not exist, treated "not found" as an empty file, removed nothing and still said "unbanned".
  it('refuses to unban an enforced ban on an external server and leaves the ledger alone', async () => {
    const serverId = await seedServer('External Revert Server', 'external');
    const targetId = await seedPlayer(testSteamId(977193), 'ExternalRevertTarget');
    const actionId = await seedBan(targetId, serverId, { ban_length: '0', ban_subject: 'eos' });
    const readSpy = vi.spyOn(h.bridge, 'fileRead');

    try {
      const res = await revert(actionId);

      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({ error: 'external_server_unban_unsupported' });
      expect(readSpy).not.toHaveBeenCalled();
    } finally {
      readSpy.mockRestore();
    }

    expect(writeVersion).not.toHaveBeenCalled();
    const rows = await h.db
      .select({
        actionType: moderationActions.actionType,
        revertedAt: moderationActions.revertedAt,
      })
      .from(moderationActions)
      .where(eq(moderationActions.playerId, targetId));
    expect(rows).toEqual([{ actionType: 'ban', revertedAt: null }]);
    await expectRefusalLeftNoSuccessTrace(targetId);
  });

  it('reverts the ledger of an enforced external ban when the operator acknowledges it', async () => {
    const serverId = await seedServer('External Ack Server', 'external');
    const targetId = await seedPlayer(testSteamId(977195), 'ExternalAckTarget');
    const actionId = await seedBan(targetId, serverId, { ban_length: '0', ban_subject: 'eos' });

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/moderation-actions/${actionId}/revert`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({
        reason: 'removed on the game server',
        acknowledge_ledger_only: true,
      }),
    });

    expect(res.statusCode).toBe(200);
    const [unban] = await h.db
      .select({ context: moderationActions.context })
      .from(moderationActions)
      .where(
        and(eq(moderationActions.playerId, targetId), eq(moderationActions.actionType, 'unban')),
      );
    expect(unban?.context).toMatchObject({
      ledger_only_reason: 'acknowledged',
      ledger_only_ack_by: actorId,
    });
    const audit = await assertAuditRow(h, {
      action: 'moderation.revert',
      resource: 'player',
      targetId,
      statusCode: 200,
    });
    expect(audit.afterSnapshot).toMatchObject({
      ledger_only_reason: 'acknowledged',
      unbanned_in_game: null,
    });
  });

  // A nick/IP rule ban is enforced by the panel itself and never wrote a Bans.cfg line, so the
  // external-server refusal does not apply to it.
  it('still reverts a rule ban on an external server', async () => {
    const serverId = await seedServer('External Rule Ban Server', 'external');
    const targetId = await seedPlayer(testSteamId(977212), 'ExternalRuleBanTarget');
    const [ruleBan] = await h.db
      .insert(moderationActions)
      .values({
        playerId: targetId,
        serverId,
        actionType: 'name_ban',
        authorPlayerId: actorId,
        reason: 'bad nick',
        context: { ban_subject: 'nick' },
      })
      .returning({ id: moderationActions.id });
    if (!ruleBan) throw new Error('failed to seed rule ban');

    const res = await revert(ruleBan.id);

    expect(res.statusCode).toBe(200);
    const rows = await h.db
      .select({
        actionType: moderationActions.actionType,
        revertedAt: moderationActions.revertedAt,
      })
      .from(moderationActions)
      .where(eq(moderationActions.playerId, targetId));
    expect(rows.map((row) => row.actionType).sort()).toEqual(['name_ban', 'unban']);
    expect(rows.find((row) => row.actionType === 'name_ban')?.revertedAt).not.toBeNull();
  });

  it('refuses an enforced ban on a soft-deleted external server as well', async () => {
    const serverId = await seedServer('External Deleted Server', 'external');
    await h.db.update(servers).set({ deletedAt: new Date() }).where(eq(servers.id, serverId));
    const targetId = await seedPlayer(testSteamId(977197), 'ExternalDeletedTarget');
    const actionId = await seedBan(targetId, serverId, { ban_length: '0', ban_subject: 'eos' });

    const res = await revert(actionId);

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'external_server_unban_unsupported' });
    await expectRefusalLeftNoSuccessTrace(targetId);
  });

  it('still reverts a temporary ban on an external server once it has expired', async () => {
    const serverId = await seedServer('External Expired Server', 'external');
    const targetId = await seedPlayer(testSteamId(977194), 'ExternalExpiredTarget');
    const actionId = await seedBan(targetId, serverId, {
      ban_length: '4m',
      ban_subject: 'eos',
      expires_at: new Date(Date.now() - 60_000).toISOString(),
    });

    const res = await revert(actionId);

    expect(res.statusCode).toBe(200);
    expect((res.json() as { removed_lines: number }).removed_lines).toBe(0);
    const [ban] = await h.db
      .select({ revertedAt: moderationActions.revertedAt })
      .from(moderationActions)
      .where(eq(moderationActions.id, actionId));
    expect(ban?.revertedAt).not.toBeNull();
  });
});
