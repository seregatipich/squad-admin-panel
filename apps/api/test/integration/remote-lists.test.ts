import {
  auditLog,
  moderationActions,
  players,
  remoteListTokens,
  roleSquadPermissions,
  roles,
} from '@squad/db/schema';
import { and, eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { invalidateAllPermissionCaches } from '../../src/lib/rbac.js';
import { createSession } from '../../src/lib/sessions.js';
import {
  REMOTE_LIST_FETCHES_PER_MINUTE,
  REMOTE_LIST_RATE_LIMIT_PREFIX,
} from '../../src/routes/remote-lists.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import {
  assertAuditRow,
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from './harness.js';

const OWNER_STEAM = testSteamId(960001);
const OUTSIDER_STEAM = testSteamId(960002);
const TEST_PLAYER_ADMIN_STEAM = testSteamId(960003);
const ADMIN_EOS = '0002b10186d9414e8e15c66eb3dbf733';
const PERMANENT_STEAM = testSteamId(960010);
const TEMPORARY_STEAM = testSteamId(960011);
const EXPIRED_STEAM = testSteamId(960012);
const REVERTED_STEAM = testSteamId(960013);
const EOS_ONLY_ID = '0002c10186d9414e8e15c66eb3dbf744';

let h: IntegrationHarness;
let ownerCookie: string;
let outsiderCookie: string;

async function createToken(kind: 'admins' | 'bans', label = `test-${kind}`) {
  const res = await h.app.inject({
    method: 'POST',
    url: '/api/v1/remote-lists/tokens',
    headers: { cookie: ownerCookie },
    payload: { kind, label },
  });
  expect(res.statusCode).toBe(201);
  return res.json() as { id: string; kind: string; label: string; token: string; url: string };
}

function fetchList(file: string, token: string, headers: Record<string, string> = {}) {
  return h.app.inject({
    method: 'GET',
    url: `/api/v1/public/remote-lists/${file}?token=${encodeURIComponent(token)}`,
    headers,
  });
}

async function seedBan(opts: {
  steamId64: bigint | null;
  eosId?: string;
  banLength: string;
  reason: string;
  createdAt?: Date;
  revertedAt?: Date;
}): Promise<string> {
  const stub = `RemoteBan${opts.steamId64 ?? opts.eosId}`;
  const [player] = await h.db
    .insert(players)
    .values({
      steamId64: opts.steamId64,
      eosId: opts.eosId ?? null,
      canonicalName: stub,
      canonicalNameNormalized: stub.toLowerCase(),
    })
    .returning({ id: players.id });
  const [action] = await h.db
    .insert(moderationActions)
    .values({
      playerId: player!.id,
      actionType: 'ban',
      authorSystemLabel: 'test-harness',
      reason: opts.reason,
      context: { ban_length: opts.banLength },
      createdAt: opts.createdAt ?? new Date(),
      revertedAt: opts.revertedAt ?? null,
    })
    .returning({ id: moderationActions.id });
  return action!.id;
}

beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: OWNER_STEAM, canonicalName: 'RemoteListsOwner' },
    bridge: makeFakeBridge(),
  });
  ownerCookie = await loginAsOwner(h);

  const outsiderRoleId = uuidv7();
  await h.db
    .insert(roles)
    .values({ id: outsiderRoleId, name: 'RemoteListsOutsider', panelAccess: true });
  await h.db.insert(players).values({
    steamId64: OUTSIDER_STEAM,
    canonicalName: 'RemoteListsOutsider',
    canonicalNameNormalized: 'remotelistsoutsider',
    roleId: outsiderRoleId,
  });
  const [outsider] = await h.db
    .select({ id: players.id })
    .from(players)
    .where(eq(players.steamId64, OUTSIDER_STEAM));
  invalidateAllPermissionCaches();
  const { token } = await createSession(h.db, h.redis, {
    playerId: outsider!.id,
    ip: null,
    userAgent: 'remote-lists-outsider',
    ttlMs: 21_600_000,
  });
  outsiderCookie = `__Host-sid=${token}`;

  const adminRoleId = uuidv7();
  await h.db.insert(roles).values({ id: adminRoleId, name: 'RemoteListsAdmin' });
  await h.db.insert(roleSquadPermissions).values([
    { roleId: adminRoleId, squadPermissionKey: 'kick' },
    { roleId: adminRoleId, squadPermissionKey: 'ban' },
  ]);
  await h.db.insert(players).values({
    steamId64: TEST_PLAYER_ADMIN_STEAM,
    eosId: ADMIN_EOS,
    canonicalName: 'RemoteListsAdminPlayer',
    canonicalNameNormalized: 'remotelistsadminplayer',
    roleId: adminRoleId,
    roleComment: 'night shift',
  });
}, 60_000);

beforeEach(async () => {
  for (const key of await h.redis.keys(`${REMOTE_LIST_RATE_LIMIT_PREFIX}*`)) await h.redis.del(key);
});

afterAll(async () => {
  invalidateAllPermissionCaches();
  await h.cleanup();
}, 60_000);

describeIfDb('remote list tokens (management)', () => {
  it('401 without a session, 403 without config:edit', async () => {
    const list = await h.app.inject({ method: 'GET', url: '/api/v1/remote-lists/tokens' });
    expect(list.statusCode).toBe(401);

    for (const request of [
      { method: 'GET', url: '/api/v1/remote-lists/tokens' },
      {
        method: 'POST',
        url: '/api/v1/remote-lists/tokens',
        payload: { kind: 'admins', label: 'nope' },
      },
      { method: 'DELETE', url: `/api/v1/remote-lists/tokens/${uuidv7()}` },
    ] as const) {
      const res = await h.app.inject({ ...request, headers: { cookie: outsiderCookie } });
      expect(res.statusCode).toBe(403);
    }
  });

  it('creates a token: the response carries the URL, the database only the hash, the audit row no secret', async () => {
    const created = await createToken('admins', 'training server');
    expect(created.url).toContain(`/api/v1/public/remote-lists/admins.cfg?token=${created.token}`);

    const [row] = await h.db
      .select()
      .from(remoteListTokens)
      .where(eq(remoteListTokens.id, created.id));
    expect(row).toMatchObject({ kind: 'admins', label: 'training server', revokedAt: null });
    expect(row?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row?.tokenHash).not.toContain(created.token);

    await assertAuditRow(h, {
      action: 'remote_list.token.create',
      resource: 'remote_list_token',
      targetId: created.id,
    });
    const audit = await h.db.select().from(auditLog).where(eq(auditLog.targetId, created.id));
    expect(audit.length).toBeGreaterThan(0);
    expect(
      JSON.stringify(audit, (_key, value) =>
        typeof value === 'bigint' ? value.toString() : value,
      ),
    ).not.toContain(created.token);

    const listed = await h.app.inject({
      method: 'GET',
      url: '/api/v1/remote-lists/tokens',
      headers: { cookie: ownerCookie },
    });
    expect(listed.statusCode).toBe(200);
    const body = listed.json() as { tokens: Array<Record<string, unknown>> };
    const entry = body.tokens.find((token) => token.id === created.id);
    expect(entry).toMatchObject({ kind: 'admins', label: 'training server', revoked_at: null });
    expect(JSON.stringify(body)).not.toContain(created.token);
    expect(entry).not.toHaveProperty('token_hash');
  });

  it('rejects an unknown kind and an empty label', async () => {
    for (const payload of [
      { kind: 'rotation', label: 'x' },
      { kind: 'bans', label: '   ' },
    ]) {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/remote-lists/tokens',
        headers: { cookie: ownerCookie },
        payload,
      });
      expect(res.statusCode).toBe(400);
    }
  });

  it('revokes a token once and audits it', async () => {
    const created = await createToken('bans', 'to revoke');
    const first = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/remote-lists/tokens/${created.id}`,
      headers: { cookie: ownerCookie },
    });
    expect(first.statusCode).toBe(204);
    await assertAuditRow(h, {
      action: 'remote_list.token.revoke',
      resource: 'remote_list_token',
      targetId: created.id,
    });
    const second = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/remote-lists/tokens/${created.id}`,
      headers: { cookie: ownerCookie },
    });
    expect(second.statusCode).toBe(404);
  });
});

describeIfDb('GET /api/v1/public/remote-lists/admins.cfg', () => {
  it('serves the roles and admins in Group=/Admin= form, with ETag revalidation', async () => {
    const { token, id } = await createToken('admins');
    const res = await fetchList('admins.cfg', token);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/plain');
    expect(res.headers['cache-control']).toBe('private, no-cache');
    expect(res.body).toContain('Group=RemoteListsAdmin:ban,kick\r\n');
    expect(res.body).toContain(`Admin=${ADMIN_EOS}:RemoteListsAdmin // night shift\r\n`);
    expect(res.body.endsWith('\r\n')).toBe(true);

    const [row] = await h.db
      .select({ lastFetchedAt: remoteListTokens.lastFetchedAt })
      .from(remoteListTokens)
      .where(eq(remoteListTokens.id, id));
    expect(row?.lastFetchedAt).toBeInstanceOf(Date);

    const etag = res.headers.etag as string;
    const revalidated = await fetchList('admins.cfg', token, { 'if-none-match': etag });
    expect(revalidated.statusCode).toBe(304);
  });

  it('follows a role change: a removed admin leaves the next fetch', async () => {
    const { token } = await createToken('admins');
    const before = await fetchList('admins.cfg', token);
    expect(before.body).toContain(`Admin=${ADMIN_EOS}:`);

    await h.db
      .update(players)
      .set({ roleId: null })
      .where(eq(players.steamId64, TEST_PLAYER_ADMIN_STEAM));
    const after = await fetchList('admins.cfg', token);
    expect(after.statusCode).toBe(200);
    expect(after.body).not.toContain(ADMIN_EOS);
  });
});

describeIfDb('GET /api/v1/public/remote-lists/bans.cfg', () => {
  it('serves active bans as bare <steamid>:<expiry> lines and reports what it cannot represent', async () => {
    const { token } = await createToken('bans');
    await seedBan({ steamId64: PERMANENT_STEAM, banLength: '0', reason: 'aimbot' });
    await seedBan({ steamId64: TEMPORARY_STEAM, banLength: '1d', reason: 'toxic' });
    await seedBan({
      steamId64: EXPIRED_STEAM,
      banLength: '1h',
      reason: 'expired',
      createdAt: new Date(Date.now() - 3 * 3_600_000),
    });
    await seedBan({
      steamId64: REVERTED_STEAM,
      banLength: '0',
      reason: 'reverted',
      revertedAt: new Date(),
    });
    await seedBan({ steamId64: null, eosId: EOS_ONLY_ID, banLength: '0', reason: 'eos only' });

    const res = await fetchList('bans.cfg', token);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/plain');
    const lines = res.body.split('\r\n').filter((line) => line.length > 0);

    expect(lines).toContain(`${PERMANENT_STEAM}:0 //aimbot`);
    const temporary = lines.find((line) => line.startsWith(`${TEMPORARY_STEAM}:`));
    expect(temporary).toMatch(/^\d{17}:\d{10} \/\/toxic$/);
    expect(res.body).not.toContain(String(EXPIRED_STEAM));
    expect(res.body).not.toContain(String(REVERTED_STEAM));
    expect(res.body).not.toContain('Banned:');
    expect(res.body).not.toContain(EOS_ONLY_ID);
    expect(lines.at(-1)).toMatch(/^\/\/ \d+ ban\(s\) without a SteamID64/);
  });

  it('drops a ban from the list once it is reverted', async () => {
    const { token } = await createToken('bans');
    const steam = testSteamId(960014);
    const actionId = await seedBan({ steamId64: steam, banLength: '0', reason: 'to lift' });
    expect((await fetchList('bans.cfg', token)).body).toContain(`${steam}:0 //to lift`);

    await h.db
      .update(moderationActions)
      .set({ revertedAt: new Date() })
      .where(eq(moderationActions.id, actionId));
    expect((await fetchList('bans.cfg', token)).body).not.toContain(String(steam));
  });
});

describeIfDb('remote list token checks', () => {
  it('answers 404 alike for an unknown token, the wrong list kind and a revoked token', async () => {
    const adminsToken = await createToken('admins');
    const revoked = await createToken('admins', 'revoked');
    await h.db
      .update(remoteListTokens)
      .set({ revokedAt: new Date() })
      .where(eq(remoteListTokens.id, revoked.id));

    const responses = [
      await fetchList('admins.cfg', 'not-a-real-token'),
      await fetchList('bans.cfg', adminsToken.token),
      await fetchList('admins.cfg', revoked.token),
    ];
    for (const res of responses) {
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'not_found' });
    }
  });

  it('400 when the token is missing, and no other file name is served', async () => {
    const missing = await h.app.inject({
      method: 'GET',
      url: '/api/v1/public/remote-lists/admins.cfg',
    });
    expect(missing.statusCode).toBe(400);
    const { token } = await createToken('admins');
    const other = await fetchList('Server.cfg', token);
    expect(other.statusCode).toBe(400);
  });

  it('429 once an address used up its fetches for the minute', async () => {
    const { token } = await createToken('admins');
    await h.redis.set(`${REMOTE_LIST_RATE_LIMIT_PREFIX}127.0.0.1`, REMOTE_LIST_FETCHES_PER_MINUTE);
    const limited = await fetchList('admins.cfg', token);
    expect(limited.statusCode).toBe(429);
  });

  it('never leaves a revoked token usable after the row is gone from the list of live tokens', async () => {
    const { token, id } = await createToken('bans');
    await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/remote-lists/tokens/${id}`,
      headers: { cookie: ownerCookie },
    });
    expect((await fetchList('bans.cfg', token)).statusCode).toBe(404);
    const rows = await h.db
      .select({ id: remoteListTokens.id })
      .from(remoteListTokens)
      .where(and(eq(remoteListTokens.id, id)));
    expect(rows).toHaveLength(1);
  });
});
