/**
 * Config snapshots of external servers (issue #212): push tokens, the public
 * ingest and the read-only config routes, exercised route → DB through the
 * real route table.
 */
import {
  auditLog,
  configSnapshotState,
  configSnapshotTokens,
  configVersions,
  players,
  roles,
  servers,
} from '@squad/db/schema';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { invalidateAllPermissionCaches } from '../../src/lib/rbac.js';
import { createSession } from '../../src/lib/sessions.js';
import {
  CONFIG_SNAPSHOT_BODY_LIMIT_BYTES,
  CONFIG_SNAPSHOT_PUSHES_PER_MINUTE,
  CONFIG_SNAPSHOT_RATE_LIMIT_PREFIX,
} from '../../src/routes/config-snapshots.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import {
  assertAuditRow,
  buildIntegrationApp,
  type FakeBridge,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from './harness.js';

const OWNER_STEAM = testSteamId(970001);
const OUTSIDER_STEAM = testSteamId(970002);

const externalBody = {
  display_name: 'Snapshot External',
  slug: 'snap-ext',
  rcon_host: '203.0.113.20',
  rcon_port: 21_114,
  rcon_password: 'snapshot-rcon-secret',
  query_port: 27_165,
  game_port: 7787,
  max_players: 100,
};

let h: IntegrationHarness;
let ownerCookie: string;
let outsiderCookie: string;
let bridgeCalls: string[] = [];
let recordingBridge: FakeBridge;

beforeAll(async () => {
  const bridge = makeFakeBridge();
  for (const method of ['fileRead', 'fileAtomicWrite'] as const) {
    const original = bridge[method] as (...args: unknown[]) => Promise<unknown>;
    (bridge as unknown as Record<string, unknown>)[method] = async (...args: unknown[]) => {
      bridgeCalls.push(method);
      return original(...args);
    };
  }
  recordingBridge = { ...bridge };
  h = await buildIntegrationApp({
    seedOwner: { steamId64: OWNER_STEAM, canonicalName: 'SnapshotOwner' },
    bridge,
  });
  ownerCookie = await loginAsOwner(h);

  const outsiderRoleId = uuidv7();
  await h.db
    .insert(roles)
    .values({ id: outsiderRoleId, name: 'SnapshotOutsider', panelAccess: true });
  const [outsider] = await h.db
    .insert(players)
    .values({
      steamId64: OUTSIDER_STEAM,
      canonicalName: 'SnapshotOutsider',
      canonicalNameNormalized: 'snapshotoutsider',
      roleId: outsiderRoleId,
    })
    .returning({ id: players.id });
  invalidateAllPermissionCaches();
  const { token } = await createSession(h.db, h.redis, {
    playerId: outsider!.id,
    ip: null,
    userAgent: 'config-snapshots-outsider',
    ttlMs: 21_600_000,
  });
  outsiderCookie = `__Host-sid=${token}`;
}, 60_000);

beforeEach(async () => {
  await h.db
    .update(servers)
    .set({ status: 'stopped', deletedAt: new Date() })
    .where(isNull(servers.deletedAt));
  Object.assign(h.bridge, recordingBridge);
  h.bridge.files.clear();
  bridgeCalls = [];
  const keys = await h.redis.keys(`${CONFIG_SNAPSHOT_RATE_LIMIT_PREFIX}*`);
  if (keys.length > 0) await h.redis.del(...keys);
});

afterAll(async () => {
  await h?.cleanup();
});

async function createExternal(slug = 'snap-ext'): Promise<string> {
  const resp = await h.app.inject({
    method: 'POST',
    url: '/api/v1/servers/external',
    headers: { cookie: ownerCookie },
    payload: { ...externalBody, slug },
  });
  expect(resp.statusCode).toBe(201);
  return resp.json<{ id: string }>().id;
}

async function createContainer(): Promise<string> {
  const resp = await h.app.inject({
    method: 'POST',
    url: '/api/v1/servers',
    headers: { cookie: ownerCookie },
    payload: {
      display_name: 'Snapshot Container',
      slug: 'snap-box',
      game_port: 7887,
      query_port: 27_265,
      beacon_port: 15_100,
      rcon_port: 21_214,
      max_players: 80,
      tickrate: 50,
      multihome: '0.0.0.0',
    },
  });
  expect(resp.statusCode).toBe(201);
  return resp.json<{ id: string }>().id;
}

interface MintedToken {
  id: string;
  token: string;
  ingest_url: string;
  instance: string;
  install_snippet: string;
}

async function mintToken(serverId: string): Promise<MintedToken> {
  const resp = await h.app.inject({
    method: 'POST',
    url: `/api/v1/servers/${serverId}/config-snapshot-tokens`,
    headers: { cookie: ownerCookie },
  });
  expect(resp.statusCode).toBe(201);
  return resp.json<MintedToken>();
}

function push(token: string | null, files: Array<{ name: string; content: string }>) {
  return h.app.inject({
    method: 'PUT',
    url: '/api/v1/public/config-snapshots',
    headers: token ? { authorization: `Bearer ${token}` } : {},
    payload: { files },
  });
}

/** JSON of a row that may hold bigint columns (`audit_log.id`). */
function serialize(value: unknown): string {
  return JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? v.toString() : v));
}

async function versionsOf(serverId: string, name: string) {
  return h.db
    .select()
    .from(configVersions)
    .where(and(eq(configVersions.serverId, serverId), eq(configVersions.filename, name)))
    .orderBy(asc(configVersions.createdAt));
}

describe('config snapshot tokens', () => {
  it('mints a token for an external server, stores only its hash and audits without it', async () => {
    const id = await createExternal();
    const minted = await mintToken(id);
    expect(minted.token).toMatch(/^sqcs_[A-Za-z0-9_-]{43}$/);
    expect(minted.ingest_url).toBe('https://panel.test/api/v1/public/config-snapshots');
    expect(minted.instance).toBe('snap-ext');
    expect(minted.install_snippet).toContain(minted.token);
    expect(minted.install_snippet).toContain('squad-config-push@snap-ext.timer');
    expect(minted.install_snippet).toContain('PANEL_URL=https://panel.test');

    const [row] = await h.db
      .select()
      .from(configSnapshotTokens)
      .where(eq(configSnapshotTokens.id, minted.id));
    expect(row?.serverId).toBe(id);
    expect(row?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row?.tokenHash).not.toContain(minted.token);

    const audit = await assertAuditRow(h, {
      action: 'server.config_snapshot_token.create',
      resource: 'config_snapshot_token',
      targetId: minted.id,
    });
    expect(serialize(audit)).not.toContain(minted.token);
  });

  it('lists tokens without secrets and revokes one', async () => {
    const id = await createExternal();
    const minted = await mintToken(id);
    const list = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/config-snapshot-tokens`,
      headers: { cookie: ownerCookie },
    });
    expect(list.statusCode).toBe(200);
    const tokens = list.json<{ tokens: Array<Record<string, unknown>> }>().tokens;
    expect(tokens).toHaveLength(1);
    expect(Object.keys(tokens[0]!).sort()).toEqual([
      'created_at',
      'id',
      'last_used_at',
      'revoked_at',
    ]);
    expect(list.body).not.toContain(minted.token);

    const revoke = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/servers/${id}/config-snapshot-tokens/${minted.id}`,
      headers: { cookie: ownerCookie },
    });
    expect(revoke.statusCode).toBe(204);
    const again = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/servers/${id}/config-snapshot-tokens/${minted.id}`,
      headers: { cookie: ownerCookie },
    });
    expect(again.statusCode).toBe(404);

    await assertAuditRow(h, {
      action: 'server.config_snapshot_token.revoke',
      resource: 'config_snapshot_token',
      targetId: minted.id,
    });
  });

  it('does not revoke a token through another server', async () => {
    const first = await createExternal('snap-ext-a');
    const second = await createExternal('snap-ext-b');
    const minted = await mintToken(first);
    const resp = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/servers/${second}/config-snapshot-tokens/${minted.id}`,
      headers: { cookie: ownerCookie },
    });
    expect(resp.statusCode).toBe(404);
    expect((await push(minted.token, [{ name: 'MOTD.cfg', content: 'hi' }])).statusCode).toBe(200);
  });

  it.each([
    ['GET', ''],
    ['POST', ''],
    ['DELETE', `/${uuidv7()}`],
  ] as const)('%s answers 409 for a container server', async (method, suffix) => {
    const id = await createContainer();
    const resp = await h.app.inject({
      method,
      url: `/api/v1/servers/${id}/config-snapshot-tokens${suffix}`,
      headers: { cookie: ownerCookie },
    });
    expect(resp.statusCode).toBe(409);
    expect(resp.json()).toMatchObject({ error: 'container_server' });
    const rows = await h.db
      .select()
      .from(configSnapshotTokens)
      .where(eq(configSnapshotTokens.serverId, id));
    expect(rows).toEqual([]);
  });

  it('answers 404 for an unknown server', async () => {
    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${uuidv7()}/config-snapshot-tokens`,
      headers: { cookie: ownerCookie },
    });
    expect(resp.statusCode).toBe(404);
  });

  it.each([
    ['GET', ''],
    ['POST', ''],
    ['DELETE', `/${uuidv7()}`],
  ] as const)('%s needs config:edit', async (method, suffix) => {
    const id = await createExternal();
    const resp = await h.app.inject({
      method,
      url: `/api/v1/servers/${id}/config-snapshot-tokens${suffix}`,
      headers: { cookie: outsiderCookie },
    });
    expect(resp.statusCode).toBe(403);
    const anonymous = await h.app.inject({
      method,
      url: `/api/v1/servers/${id}/config-snapshot-tokens${suffix}`,
    });
    expect(anonymous.statusCode).toBe(401);
  });
});

describe('PUT /api/v1/public/config-snapshots', () => {
  it('refuses a missing, malformed, unknown or revoked token with the same 401', async () => {
    const id = await createExternal();
    const minted = await mintToken(id);
    const files = [{ name: 'MOTD.cfg', content: 'hello' }];
    expect((await push(null, files)).statusCode).toBe(401);
    const malformed = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/public/config-snapshots',
      headers: { authorization: `Basic ${minted.token}` },
      payload: { files },
    });
    expect(malformed.statusCode).toBe(401);
    const unknown = await push('sqcs_not-a-real-token', files);
    expect(unknown.statusCode).toBe(401);
    expect(unknown.json()).toEqual({ error: 'invalid_token' });

    await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/servers/${id}/config-snapshot-tokens/${minted.id}`,
      headers: { cookie: ownerCookie },
    });
    const revoked = await push(minted.token, files);
    expect(revoked.statusCode).toBe(401);
    expect(revoked.json()).toEqual(unknown.json());
    expect(await versionsOf(id, 'MOTD.cfg')).toEqual([]);
  });

  it('refuses a token whose server was deleted', async () => {
    const id = await createExternal();
    const minted = await mintToken(id);
    await h.db
      .update(servers)
      .set({ status: 'stopped', deletedAt: new Date() })
      .where(eq(servers.id, id));
    expect((await push(minted.token, [{ name: 'MOTD.cfg', content: 'x' }])).statusCode).toBe(401);
  });

  it('stores allowlisted files, ignores the rest and never stores License.cfg', async () => {
    const id = await createExternal();
    const minted = await mintToken(id);
    const resp = await push(minted.token, [
      { name: 'Server.cfg', content: 'ServerName="Snapshot"\n' },
      { name: 'License.cfg', content: 'LicenseId=1\nLicenseKey=plaintext-license\n' },
      { name: 'Unknown.cfg', content: 'x' },
      { name: '../Server.cfg', content: 'x' },
    ]);
    expect(resp.statusCode).toBe(200);
    expect(resp.json()).toEqual({
      received: 1,
      stored_versions: ['Server.cfg'],
      unchanged: [],
      ignored: ['License.cfg', 'Unknown.cfg', '../Server.cfg'],
    });
    const rows = await h.db.select().from(configVersions).where(eq(configVersions.serverId, id));
    expect(rows.map((r) => r.filename)).toEqual(['Server.cfg']);
    expect(JSON.stringify(rows)).not.toContain('plaintext-license');
    const [row] = rows;
    expect(row).toMatchObject({
      authorPlayerId: null,
      authorLabel: 'игровой хост',
      message: 'снимок с игрового хоста',
      parentVersionId: null,
    });
    expect(bridgeCalls).toEqual([]);

    const [token] = await h.db
      .select()
      .from(configSnapshotTokens)
      .where(eq(configSnapshotTokens.id, minted.id));
    expect(token?.lastUsedAt).toBeInstanceOf(Date);
    const [state] = await h.db
      .select()
      .from(configSnapshotState)
      .where(eq(configSnapshotState.serverId, id));
    expect(state?.files).toEqual(['Server.cfg']);
  });

  it('masks the RCON password and remote-list credentials before storing', async () => {
    const id = await createExternal();
    const minted = await mintToken(id);
    const resp = await push(minted.token, [
      { name: 'Rcon.cfg', content: 'Port=21114\nPassword=hunter2-secret\nMaxConnections=4\n' },
      {
        name: 'RemoteBanListHosts.cfg',
        content:
          'https://panel.example/api/v1/public/remote-lists/bans.cfg?token=raw-ban-token&v=1\n' +
          'https://user:url-password@lists.example/bans.cfg?apikey=raw-api-key\n',
      },
      {
        name: 'RemoteAdminListHosts.cfg',
        content: 'https://panel.example/admins.cfg?TOKEN=raw-admin-token\n',
      },
    ]);
    expect(resp.statusCode).toBe(200);
    const rows = await h.db.select().from(configVersions).where(eq(configVersions.serverId, id));
    const stored = JSON.stringify(rows.map((r) => r.content));
    for (const secret of [
      'hunter2-secret',
      'raw-ban-token',
      'url-password',
      'raw-api-key',
      'raw-admin-token',
    ]) {
      expect(stored).not.toContain(secret);
    }
    const byName = new Map(rows.map((r) => [r.filename, r.content]));
    expect(byName.get('Rcon.cfg')).toBe('Port=21114\nPassword=********\nMaxConnections=4\n');
    expect(byName.get('RemoteBanListHosts.cfg')).toBe(
      'https://panel.example/api/v1/public/remote-lists/bans.cfg?token=********&v=1\n' +
        'https://user:********@lists.example/bans.cfg?apikey=********\n',
    );
    expect(byName.get('RemoteAdminListHosts.cfg')).toBe(
      'https://panel.example/admins.cfg?TOKEN=********\n',
    );
  });

  it('versions only changed files, chains parents and stores nothing for an identical push', async () => {
    const id = await createExternal();
    const minted = await mintToken(id);
    const files = [
      { name: 'Server.cfg', content: 'ServerName="One"\n' },
      { name: 'MOTD.cfg', content: 'welcome\n' },
    ];
    expect((await push(minted.token, files)).json()).toMatchObject({
      stored_versions: ['MOTD.cfg', 'Server.cfg'],
      unchanged: [],
    });
    const auditCount = async () =>
      (
        await h.db
          .select()
          .from(auditLog)
          .where(and(eq(auditLog.actionType, 'server.config.snapshot'), eq(auditLog.targetId, id)))
      ).length;
    expect(await auditCount()).toBe(1);

    const identical = await push(minted.token, files);
    expect(identical.json()).toEqual({
      received: 2,
      stored_versions: [],
      unchanged: ['MOTD.cfg', 'Server.cfg'],
      ignored: [],
    });
    expect(await versionsOf(id, 'Server.cfg')).toHaveLength(1);
    expect(await auditCount()).toBe(1);

    const changed = await push(minted.token, [
      { name: 'Server.cfg', content: 'ServerName="Two"\n' },
      { name: 'MOTD.cfg', content: 'welcome\n' },
    ]);
    expect(changed.json()).toMatchObject({
      stored_versions: ['Server.cfg'],
      unchanged: ['MOTD.cfg'],
    });
    const versions = await versionsOf(id, 'Server.cfg');
    expect(versions).toHaveLength(2);
    expect(versions[1]?.parentVersionId).toBe(versions[0]?.id);
    expect(await auditCount()).toBe(2);
    const [audit] = await h.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.actionType, 'server.config.snapshot'), eq(auditLog.targetId, id)))
      .orderBy(asc(auditLog.id))
      .limit(1);
    expect(audit).toMatchObject({ actorKind: 'system', actorSystemLabel: 'config-snapshot' });
    expect(serialize(audit)).not.toContain(minted.token);
  });

  it('refuses a duplicate file name and stores nothing', async () => {
    const id = await createExternal();
    const minted = await mintToken(id);
    const resp = await push(minted.token, [
      { name: 'MOTD.cfg', content: 'a' },
      { name: 'MOTD.cfg', content: 'b' },
    ]);
    expect(resp.statusCode).toBe(400);
    expect(resp.json()).toMatchObject({ error: 'duplicate_file', name: 'MOTD.cfg' });
    expect(await versionsOf(id, 'MOTD.cfg')).toEqual([]);
  });

  it('refuses an empty push', async () => {
    const id = await createExternal();
    const minted = await mintToken(id);
    expect((await push(minted.token, [])).statusCode).toBe(400);
  });

  it('answers 413 for a body over the limit and stores nothing', async () => {
    const id = await createExternal();
    const minted = await mintToken(id);
    const chunk = 'x'.repeat(900 * 1024);
    const files = ['Bans.cfg', 'Admins.cfg', 'MOTD.cfg'].map((name) => ({ name, content: chunk }));
    expect(JSON.stringify({ files }).length).toBeGreaterThan(CONFIG_SNAPSHOT_BODY_LIMIT_BYTES);
    const resp = await push(minted.token, files);
    expect(resp.statusCode).toBe(413);
    const rows = await h.db.select().from(configVersions).where(eq(configVersions.serverId, id));
    expect(rows).toEqual([]);
  });

  it('rate-limits pushes per IP', async () => {
    const id = await createExternal();
    const minted = await mintToken(id);
    await h.redis.set(
      `${CONFIG_SNAPSHOT_RATE_LIMIT_PREFIX}127.0.0.1`,
      String(CONFIG_SNAPSHOT_PUSHES_PER_MINUTE),
      'EX',
      60,
    );
    const resp = await push(minted.token, [{ name: 'MOTD.cfg', content: 'x' }]);
    expect(resp.statusCode).toBe(429);
    expect(await versionsOf(id, 'MOTD.cfg')).toEqual([]);
  });
});

describe('config routes of an external server (read-only)', () => {
  it('lists every snapshot file as missing until the first push', async () => {
    const id = await createExternal();
    const resp = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs`,
      headers: { cookie: ownerCookie },
    });
    expect(resp.statusCode).toBe(200);
    const body = resp.json<{
      items: Array<{ name: string; exists: boolean; writable: boolean; source: string }>;
      read_only: boolean;
      snapshot_at: string | null;
    }>();
    expect(body.read_only).toBe(true);
    expect(body.snapshot_at).toBeNull();
    expect(body.items.map((i) => i.name)).not.toContain('License.cfg');
    expect(body.items.every((i) => !i.exists && !i.writable && i.source === 'snapshot')).toBe(true);
    const content = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs/Server.cfg`,
      headers: { cookie: ownerCookie },
    });
    expect(content.statusCode).toBe(404);
    expect(content.json()).toEqual({ error: 'file_not_found' });
    const drift = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs/drift`,
      headers: { cookie: ownerCookie },
    });
    expect(drift.statusCode).toBe(200);
    expect(drift.json()).toMatchObject({ items: [] });
    expect(bridgeCalls).toEqual([]);
  });

  it('serves list, content, history, versions and blame from the pushed copies', async () => {
    const id = await createExternal();
    const minted = await mintToken(id);
    await push(minted.token, [
      { name: 'Server.cfg', content: 'ServerName="One"\n' },
      { name: 'Rcon.cfg', content: 'Port=21114\nPassword=real-secret\n' },
    ]);
    await push(minted.token, [
      { name: 'Server.cfg', content: 'ServerName="One"\nMaxPlayers=100\n' },
      { name: 'Rcon.cfg', content: 'Port=21114\nPassword=real-secret\n' },
    ]);

    const list = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs`,
      headers: { cookie: ownerCookie },
    });
    const body = list.json<{
      items: Array<{
        name: string;
        exists: boolean;
        sha256: string | null;
        size: number;
        snapshot_at: string | null;
      }>;
      snapshot_at: string | null;
    }>();
    expect(body.snapshot_at).not.toBeNull();
    const server = body.items.find((i) => i.name === 'Server.cfg');
    expect(server).toMatchObject({ exists: true, size: 32, snapshot_at: body.snapshot_at });
    expect(server?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(body.items.find((i) => i.name === 'MOTD.cfg')).toMatchObject({
      exists: false,
      sha256: null,
    });

    const content = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs/Rcon.cfg`,
      headers: { cookie: ownerCookie },
    });
    expect(content.statusCode).toBe(200);
    expect(content.json()).toMatchObject({
      name: 'Rcon.cfg',
      content: 'Port=21114\nPassword=********\n',
      source: 'snapshot',
      writable: false,
    });
    expect(content.body).not.toContain('real-secret');

    const history = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs/Server.cfg/history`,
      headers: { cookie: ownerCookie },
    });
    expect(history.statusCode).toBe(200);
    const versions = history.json<{
      items: Array<{ id: string; author_canonical_name: string; message: string }>;
    }>().items;
    expect(versions).toHaveLength(2);
    expect(versions[0]).toMatchObject({
      author_canonical_name: 'игровой хост',
      message: 'снимок с игрового хоста',
    });

    const version = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs/Server.cfg/versions/${versions[1]!.id}`,
      headers: { cookie: ownerCookie },
    });
    expect(version.statusCode).toBe(200);
    expect(version.json()).toMatchObject({ content: 'ServerName="One"\n' });

    const blame = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs/Server.cfg/blame`,
      headers: { cookie: ownerCookie },
    });
    expect(blame.statusCode).toBe(200);
    const lines = blame.json<{ lines: Array<{ text: string; version_id: string }> }>().lines;
    // Newest first in history: [0] added MaxPlayers, [1] is the first push.
    expect(lines.slice(0, 2)).toEqual([
      expect.objectContaining({ text: 'ServerName="One"', version_id: versions[1]!.id }),
      expect.objectContaining({ text: 'MaxPlayers=100', version_id: versions[0]!.id }),
    ]);
    expect(bridgeCalls).toEqual([]);
  });

  it('shows a file the host stopped sending as missing but keeps its history', async () => {
    const id = await createExternal();
    const minted = await mintToken(id);
    await push(minted.token, [
      { name: 'Server.cfg', content: 'a\n' },
      { name: 'MOTD.cfg', content: 'b\n' },
    ]);
    await push(minted.token, [{ name: 'Server.cfg', content: 'a\n' }]);
    const list = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs`,
      headers: { cookie: ownerCookie },
    });
    const motd = list
      .json<{ items: Array<{ name: string; exists: boolean }> }>()
      .items.find((i) => i.name === 'MOTD.cfg');
    expect(motd?.exists).toBe(false);
    const content = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs/MOTD.cfg`,
      headers: { cookie: ownerCookie },
    });
    expect(content.statusCode).toBe(404);
    const history = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs/MOTD.cfg/history`,
      headers: { cookie: ownerCookie },
    });
    expect(history.json<{ total: number }>().total).toBe(1);
  });

  it.each([
    ['PUT', '/configs/Server.cfg', { content: 'ServerName="Hijack"\n' }],
    ['POST', '/configs/Server.cfg/restore/VERSION', {}],
    ['POST', '/configs/Server.cfg/drift/accept', {}],
    ['POST', '/configs/Server.cfg/drift/revert', {}],
    ['POST', '/configs/Server.cfg/reset-default', {}],
  ] as const)(
    '%s %s answers 409 external_server and writes nothing',
    async (method, suffix, payload) => {
      const id = await createExternal();
      const minted = await mintToken(id);
      await push(minted.token, [{ name: 'Server.cfg', content: 'ServerName="One"\n' }]);
      const [tip] = await versionsOf(id, 'Server.cfg');
      bridgeCalls = [];
      const resp = await h.app.inject({
        method,
        url: `/api/v1/servers/${id}${suffix.replace('VERSION', tip!.id)}`,
        headers: { cookie: ownerCookie },
        payload,
      });
      expect(resp.statusCode).toBe(409);
      expect(resp.json()).toMatchObject({ error: 'external_server' });
      expect(await versionsOf(id, 'Server.cfg')).toHaveLength(1);
      expect(bridgeCalls).toEqual([]);
    },
  );
});
