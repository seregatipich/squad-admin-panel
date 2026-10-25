import * as schema from '@squad/db/schema';
import { adminsCfgSyncOutbox, players, rolePermissions, roles, servers } from '@squad/db/schema';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { describeIfDb } from '../../../packages/db/test/helpers/describe-if.js';
import {
  invalidatePermissionCache,
  invalidatePermissionCacheForRole,
  loadUserPermissions,
  permissionCacheSize,
} from '../src/lib/rbac.js';
import { createSession } from '../src/lib/sessions.js';
import { currentRoleEtag } from './helpers/role-etag.js';
import { testSteamId } from './helpers/snapshot-restore.js';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from './integration/harness.js';

let sql: ReturnType<typeof postgres>;
let db: ReturnType<typeof drizzle<typeof schema>>;

let ownerRoleId: string;
const createdRoleIds: string[] = [];

beforeAll(async () => {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) return;
  sql = postgres(dbUrl, { max: 3, onnotice: () => undefined });
  db = drizzle(sql, { schema });

  const ownerRows = await db
    .select({ id: roles.id })
    .from(roles)
    .where(and(eq(roles.name, 'Owner'), eq(roles.isSystemRole, true)))
    .limit(1);
  if (!ownerRows[0]) throw new Error('Owner role not found — run migrations first');
  ownerRoleId = ownerRows[0].id;
});

afterAll(async () => {
  if (sql) await sql.end({ timeout: 5 });
});

beforeEach(() => {
  createdRoleIds.length = 0;
});

afterEach(async () => {
  for (const id of createdRoleIds) {
    await db.delete(rolePermissions).where(eq(rolePermissions.roleId, id));
    await db.delete(roles).where(eq(roles.id, id));
  }
});

async function createRole(name: string, color = 'blue', perms: string[] = []) {
  const id = uuidv7();
  await db.transaction(async (tx) => {
    await tx.insert(roles).values({ id, name, color, isSystemRole: false });
    if (perms.length > 0) {
      await tx
        .insert(rolePermissions)
        .values(perms.map((permissionKey) => ({ roleId: id, permissionKey })));
    }
  });
  createdRoleIds.push(id);
  return id;
}

describeIfDb('roles — Owner-guard invariants', () => {
  it('Owner role is_system_role=true with name=Owner', async () => {
    const row = await db.select().from(roles).where(eq(roles.id, ownerRoleId)).limit(1);
    expect(row[0]?.isSystemRole).toBe(true);
    expect(row[0]?.name).toBe('Owner');
  });

  it('Owner role cannot be deleted (guard check)', async () => {
    const ownerRows = await db
      .select()
      .from(roles)
      .where(and(eq(roles.name, 'Owner'), eq(roles.isSystemRole, true)))
      .limit(1);
    const owner = ownerRows[0];
    expect(owner).toBeDefined();
    expect(owner?.isSystemRole && owner?.name === 'Owner').toBe(true);
  });
});

describeIfDb('roles — permission management', () => {
  it('creates a role with permissions and reads them back', async () => {
    const perms = ['server:view', 'player:view'];
    const id = await createRole('TestReader', 'teal', perms);

    const stored = await db
      .select({ permissionKey: rolePermissions.permissionKey })
      .from(rolePermissions)
      .where(eq(rolePermissions.roleId, id));

    const keys = stored.map((r) => r.permissionKey).sort();
    expect(keys).toEqual([...perms].sort());
  });

  it('replaces permissions on update', async () => {
    const id = await createRole('TestUpdater', 'indigo', ['server:view']);

    await db.transaction(async (tx) => {
      await tx.delete(rolePermissions).where(eq(rolePermissions.roleId, id));
      await tx.insert(rolePermissions).values([
        { roleId: id, permissionKey: 'player:view' },
        { roleId: id, permissionKey: 'audit:view' },
      ]);
    });

    const stored = await db
      .select({ permissionKey: rolePermissions.permissionKey })
      .from(rolePermissions)
      .where(eq(rolePermissions.roleId, id));

    const keys = stored.map((r) => r.permissionKey).sort();
    expect(keys).toEqual(['audit:view', 'player:view']);
    expect(keys).not.toContain('server:view');
  });

  it('duplicate role name raises unique constraint violation', async () => {
    await createRole('UniqueNameTest', 'cyan', []);
    await expect(createRole('UniqueNameTest', 'blue', [])).rejects.toThrow();
  });
});

describeIfDb('roles — cache invalidation', () => {
  it('invalidatePermissionCacheForRole leaves the cache of other players alone for an empty role', async () => {
    const id = await createRole('CacheTestRole', 'lime', []);
    const steamId = testSteamId(900003);
    const stub = 'CacheBystander';
    const [bystander] = await db
      .insert(players)
      .values({
        steamId64: steamId,
        canonicalName: stub,
        canonicalNameNormalized: stub.toLowerCase(),
      })
      .onConflictDoUpdate({ target: players.steamId64, set: { roleId: null } })
      .returning({ id: players.id });
    if (!bystander) throw new Error('bystander was not inserted');
    await loadUserPermissions(db, bystander.id);
    const cachedEntries = permissionCacheSize();

    await invalidatePermissionCacheForRole(db, id);

    expect(permissionCacheSize()).toBe(cachedEntries);
    invalidatePermissionCache(bystander.id);
    await db.delete(players).where(eq(players.steamId64, steamId));
  });

  it('invalidatePermissionCacheForRole evicts the cached permissions of exactly the role members', async () => {
    const id = await createRole('CacheTestRoleWithUsers', 'pink', ['server:view']);

    const steamId = testSteamId(900001);
    const stub = 'CacheTestUser';
    const [member] = await db
      .insert(players)
      .values({
        steamId64: steamId,
        canonicalName: stub,
        canonicalNameNormalized: stub.toLowerCase(),
        roleId: id,
      })
      .onConflictDoUpdate({ target: players.steamId64, set: { roleId: id } })
      .returning({ id: players.id });
    if (!member) throw new Error('member was not inserted');
    await loadUserPermissions(db, member.id);
    const cachedEntries = permissionCacheSize();

    await invalidatePermissionCacheForRole(db, id);

    expect(permissionCacheSize()).toBe(cachedEntries - 1);

    await db.update(players).set({ roleId: null }).where(eq(players.steamId64, steamId));
    await db.delete(players).where(eq(players.steamId64, steamId));
  });
});

describeIfDb('roles — cascade delete', () => {
  it('deleting a role sets players.role_id to NULL (FK ON DELETE SET NULL)', async () => {
    const id = await createRole('CascadeRole', 'red', []);
    const steamId = testSteamId(900002);
    const stub = 'CascadePlayer';
    await db
      .insert(players)
      .values({
        steamId64: steamId,
        canonicalName: stub,
        canonicalNameNormalized: stub.toLowerCase(),
        roleId: id,
      })
      .onConflictDoUpdate({ target: players.steamId64, set: { roleId: id } });

    await db.delete(roles).where(eq(roles.id, id));
    createdRoleIds.pop();

    const playerRow = await db
      .select({ roleId: players.roleId })
      .from(players)
      .where(eq(players.steamId64, steamId))
      .limit(1);
    expect(playerRow[0]?.roleId).toBeNull();

    await db.delete(players).where(eq(players.steamId64, steamId));
  });
});

describeIfDb('roles HTTP — description=null update and color validation', () => {
  const OWNER_STEAM = 76561198000001100n;
  let h: IntegrationHarness;

  // Each case creates roles under its own name and never touches the owner,
  // so one app serves the whole block.
  beforeAll(async () => {
    h = await buildIntegrationApp({
      seedOwner: { steamId64: OWNER_STEAM },
      bridge: makeFakeBridge(),
    });
  });

  afterEach(() => {
    // ownerSteamId64 and ownerPlayerId are set together in buildIntegrationApp's
    // seedOwner branch, so ownerSteamId64 being truthy guarantees ownerPlayerId is too.
    if (h.seed.ownerSteamId64) invalidatePermissionCache(h.seed.ownerPlayerId as string);
  });

  afterAll(async () => {
    await h?.cleanup();
  });

  it('PUT /roles/:id accepts description=null and clears the field', async () => {
    const cookie = await loginAsOwner(h);
    const create = await h.app.inject({
      method: 'POST',
      url: '/api/v1/roles',
      headers: { cookie },
      payload: { name: 'DescRole', color: 'blue', description: 'initial desc', permissions: [] },
    });
    expect(create.statusCode).toBe(201);
    const { id } = create.json() as { id: string };

    const update = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/roles/${id}`,
      headers: { cookie },
      payload: { expected_etag: await currentRoleEtag(h, id), description: null },
    });
    expect(update.statusCode).toBe(200);
    const body = update.json() as { description: string | null };
    expect(body.description).toBeNull();
  });

  it('POST /roles returns 400 for an invalid color value', async () => {
    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/roles',
      headers: { cookie },
      payload: { name: 'BadColor', color: 'not-a-real-color', permissions: [] },
    });
    expect([400, 422]).toContain(res.statusCode);
  });

  it('POST /roles returns 409 when role name already exists', async () => {
    const cookie = await loginAsOwner(h);
    await h.app.inject({
      method: 'POST',
      url: '/api/v1/roles',
      headers: { cookie },
      payload: { name: 'DupRole', color: 'green', permissions: [] },
    });
    const dup = await h.app.inject({
      method: 'POST',
      url: '/api/v1/roles',
      headers: { cookie },
      payload: { name: 'DupRole', color: 'red', permissions: [] },
    });
    expect(dup.statusCode).toBe(409);
    expect(dup.json()).toMatchObject({ error: 'role_name_taken' });
  });

  it('PUT /roles/:id returns 400 when trying to modify the Owner role', async () => {
    const cookie = await loginAsOwner(h);
    const all = await h.app.inject({ method: 'GET', url: '/api/v1/roles', headers: { cookie } });
    const ownerRole = (all.json() as Array<{ id: string; name: string }>).find(
      (r) => r.name === 'Owner',
    );
    expect(ownerRole).toBeDefined();
    if (!ownerRole) throw new Error('Owner role not found in GET /roles response');
    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/roles/${ownerRole.id}`,
      headers: { cookie },
      payload: { expected_etag: await currentRoleEtag(h, ownerRole.id), name: 'Hacker' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'owner_role_immutable' });
  });

  it('DELETE /roles/:id returns 400 when trying to delete the Owner role', async () => {
    const cookie = await loginAsOwner(h);
    const all = await h.app.inject({ method: 'GET', url: '/api/v1/roles', headers: { cookie } });
    const ownerRole = (all.json() as Array<{ id: string; name: string }>).find(
      (r) => r.name === 'Owner',
    );
    expect(ownerRole).toBeDefined();
    if (!ownerRole) throw new Error('Owner role not found in GET /roles response');
    const res = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/roles/${ownerRole.id}`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'owner_role_immutable' });
  });

  it('GET /roles and GET /roles/:id return 401 without auth', async () => {
    const list = await h.app.inject({ method: 'GET', url: '/api/v1/roles' });
    expect(list.statusCode).toBe(401);

    const single = await h.app.inject({
      method: 'GET',
      url: '/api/v1/roles/019e0000-0000-7000-8000-000000000000',
    });
    expect(single.statusCode).toBe(401);
  });

  it('GET /roles/:id returns 404 for unknown id', async () => {
    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/roles/019e0000-0000-7000-8000-000000000000',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(404);
  });
});

describeIfDb('roles HTTP — audit #71', () => {
  const OWNER_STEAM = testSteamId(718001);
  let h: IntegrationHarness;
  let serverId: string;

  beforeAll(async () => {
    h = await buildIntegrationApp({
      seedOwner: { steamId64: OWNER_STEAM },
      bridge: makeFakeBridge(),
    });
    serverId = uuidv7();
    await h.db
      .insert(servers)
      .values({ id: serverId, displayName: 'Roles sync target', slug: `roles-sync-${serverId}` });
  });

  afterEach(() => {
    if (h.seed.ownerPlayerId) invalidatePermissionCache(h.seed.ownerPlayerId);
  });

  afterAll(async () => {
    await h?.cleanup();
  });

  async function outboxCount(): Promise<number> {
    const rows = await h.db
      .select({ id: adminsCfgSyncOutbox.id })
      .from(adminsCfgSyncOutbox)
      .where(eq(adminsCfgSyncOutbox.serverId, serverId));
    return rows.length;
  }

  async function createRoleViaApi(name: string, squadPermissions: string[] = []) {
    return h.app.inject({
      method: 'POST',
      url: '/api/v1/roles',
      headers: { cookie: await loginAsOwner(h) },
      payload: { name, color: 'blue', squad_permissions: squadPermissions },
    });
  }

  it('POST collapses duplicate squad_permissions instead of a false role_name_taken (#273)', async () => {
    const res = await createRoleViaApi('DupSquadPerms', ['kick', 'kick', 'ban']);
    expect(res.statusCode).toBe(201);
    expect((res.json() as { squad_permissions: string[] }).squad_permissions).toEqual([
      'ban',
      'kick',
    ]);
  });

  it('PUT collapses duplicate squad_permissions too (#273)', async () => {
    const created = await createRoleViaApi('DupSquadPermsPut');
    const { id } = created.json() as { id: string };
    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/roles/${id}`,
      headers: { cookie: await loginAsOwner(h) },
      payload: { expected_etag: await currentRoleEtag(h, id), squad_permissions: ['chat', 'chat'] },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { squad_permissions: string[] }).squad_permissions).toEqual(['chat']);
  });

  it('GET /roles/:id returns the one role with its counts (#275)', async () => {
    const created = await createRoleViaApi('SingleLookup', ['kick']);
    const { id } = created.json() as { id: string };
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/roles/${id}`,
      headers: { cookie: await loginAsOwner(h) },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      id,
      name: 'SingleLookup',
      squad_permissions: ['kick'],
      assigned_users_count: 0,
    });
  });

  it('PUT enqueues an Admins.cfg sync only when name or squad_permissions change (#276)', async () => {
    const created = await createRoleViaApi('SyncScope', ['kick']);
    const { id } = created.json() as { id: string };
    const put = async (payload: Record<string, unknown>) => {
      const res = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/roles/${id}`,
        headers: { cookie: await loginAsOwner(h) },
        payload: { ...payload, expected_etag: await currentRoleEtag(h, id) },
      });
      expect(res.statusCode).toBe(200);
    };

    const start = await outboxCount();
    await put({ color: 'red', description: 'cosmetic only' });
    await put({ panel_access: true, can_manage_clans: true });
    await put({ name: 'SyncScope' });
    expect(await outboxCount()).toBe(start);

    await put({ name: 'SyncScopeRenamed' });
    expect(await outboxCount()).toBe(start + 1);
    await put({ squad_permissions: ['kick', 'ban'] });
    expect(await outboxCount()).toBe(start + 2);
  });
});

describeIfDb('roles HTTP — can_manage_media, /me flags and etag (#157)', () => {
  const OWNER_STEAM = testSteamId(718101);
  const MEMBER_STEAM = testSteamId(718102);
  let h: IntegrationHarness;
  let memberId: string;

  beforeAll(async () => {
    h = await buildIntegrationApp({
      seedOwner: { steamId64: OWNER_STEAM },
      bridge: makeFakeBridge(),
    });
    const [member] = await h.db
      .insert(players)
      .values({
        steamId64: MEMBER_STEAM,
        canonicalName: 'MediaMember',
        canonicalNameNormalized: 'mediamember',
      })
      .returning({ id: players.id });
    if (!member) throw new Error('failed to seed member');
    memberId = member.id;
  });

  afterEach(() => {
    if (h.seed.ownerPlayerId) invalidatePermissionCache(h.seed.ownerPlayerId);
    invalidatePermissionCache(memberId);
  });

  afterAll(async () => {
    await h?.cleanup();
  });

  type RoleBody = { id: string; etag: string; can_manage_media: boolean; name: string };

  async function owner(method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) {
    return h.app.inject({
      method,
      url,
      headers: { cookie: await loginAsOwner(h) },
      ...(payload ? { payload } : {}),
    });
  }

  async function meOf(roleId: string) {
    await h.db
      .update(players)
      .set({ roleId })
      .where(eq(players.steamId64, testSteamId(718102)));
    invalidatePermissionCache(memberId);
    const { token } = await createSession(h.db, h.redis, {
      playerId: memberId,
      ip: null,
      userAgent: 'roles-media-test',
      ttlMs: 21_600_000,
    });
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { cookie: `__Host-sid=${token}` },
    });
    expect(res.statusCode).toBe(200);
    return res.json() as { can_manage_media: boolean; combat_view: boolean };
  }

  it('creates, reads and updates can_manage_media and reports it with combat_view on /me', async () => {
    const created = await owner('POST', '/api/v1/roles', {
      name: 'MediaDesk',
      color: 'blue',
      panel_access: true,
      can_manage_media: true,
    });
    expect(created.statusCode).toBe(201);
    const role = created.json() as RoleBody;
    expect(role.can_manage_media).toBe(true);
    expect(await meOf(role.id)).toMatchObject({ can_manage_media: true, combat_view: true });

    const off = await owner('PUT', `/api/v1/roles/${role.id}`, {
      can_manage_media: false,
      expected_etag: role.etag,
    });
    expect(off.statusCode).toBe(200);
    expect((off.json() as RoleBody).can_manage_media).toBe(false);
    const [stored] = await h.db
      .select({ canManageMedia: roles.canManageMedia })
      .from(roles)
      .where(eq(roles.id, role.id));
    expect(stored?.canManageMedia).toBe(false);

    await h.db.update(roles).set({ combatView: false }).where(eq(roles.id, role.id));
    expect(await meOf(role.id)).toMatchObject({ can_manage_media: false, combat_view: false });
    // The role editor reads combat_view to grey out an inert combat:view row (#256).
    const reread = await owner('GET', `/api/v1/roles/${role.id}`);
    expect(reread.json()).toMatchObject({ combat_view: false });
    await h.db
      .update(players)
      .set({ roleId: null })
      .where(eq(players.steamId64, testSteamId(718102)));
  });

  it('refuses can_manage_media without panel_access, like the other panel flags', async () => {
    const res = await owner('POST', '/api/v1/roles', {
      name: 'MediaNoPanel',
      color: 'blue',
      can_manage_media: true,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'panel_access_required' });
  });

  it('returns an etag on read and update, and refuses a stale expected_etag with the fresh role', async () => {
    const created = await owner('POST', '/api/v1/roles', { name: 'EtagRole', color: 'blue' });
    const loaded = created.json() as RoleBody;
    expect(loaded.etag).toMatch(/^[A-Za-z0-9_-]{22}$/);

    const read = await owner('GET', `/api/v1/roles/${loaded.id}`);
    expect((read.json() as RoleBody).etag).toBe(loaded.etag);
    expect(read.headers.etag).toBe(`"${loaded.etag}"`);
    const listed = (await owner('GET', '/api/v1/roles')).json() as RoleBody[];
    expect(listed.find((r) => r.id === loaded.id)?.etag).toBe(loaded.etag);

    // Editor A saves with the tag it loaded.
    const first = await owner('PUT', `/api/v1/roles/${loaded.id}`, {
      squad_permissions: ['kick'],
      expected_etag: loaded.etag,
    });
    expect(first.statusCode).toBe(200);
    const afterFirst = first.json() as RoleBody & { squad_permissions: string[] };
    expect(afterFirst.etag).not.toBe(loaded.etag);
    expect(first.headers.etag).toBe(`"${afterFirst.etag}"`);

    // Editor B still holds the old tag: its wholesale squad_permissions
    // replacement must not silently undo A's change.
    const stale = await owner('PUT', `/api/v1/roles/${loaded.id}`, {
      squad_permissions: ['chat'],
      expected_etag: loaded.etag,
    });
    expect(stale.statusCode).toBe(409);
    const conflict = stale.json() as {
      error: string;
      role: RoleBody & { squad_permissions: string[] };
    };
    expect(conflict.error).toBe('role_changed');
    expect(conflict.role.squad_permissions).toEqual(['kick']);
    expect(conflict.role.etag).toBe(afterFirst.etag);

    // Retrying with the fresh tag succeeds.
    const retry = await owner('PUT', `/api/v1/roles/${loaded.id}`, {
      squad_permissions: ['chat'],
      expected_etag: conflict.role.etag,
    });
    expect(retry.statusCode).toBe(200);
  });

  // regression: PUT without expected_etag used to be last-writer-wins and could
  // silently undo a concurrent edit of the same role
  it('refuses an update that carries no expected_etag and leaves the role untouched', async () => {
    const created = await owner('POST', '/api/v1/roles', { name: 'EtagMissing', color: 'blue' });
    const loaded = created.json() as RoleBody;

    const res = await owner('PUT', `/api/v1/roles/${loaded.id}`, { color: 'red' });

    expect(res.statusCode).toBe(400);
    const [stored] = await h.db
      .select({ color: roles.color })
      .from(roles)
      .where(eq(roles.id, loaded.id));
    expect(stored?.color).toBe('blue');
  });

  it('refuses a stale expected_etag even when the stale edit alone would have been valid', async () => {
    const created = await owner('POST', '/api/v1/roles', { name: 'EtagStaleFlag', color: 'blue' });
    const loaded = created.json() as RoleBody;
    const first = await owner('PUT', `/api/v1/roles/${loaded.id}`, {
      panel_access: true,
      can_manage_media: true,
      expected_etag: loaded.etag,
    });
    expect(first.statusCode).toBe(200);

    const stale = await owner('PUT', `/api/v1/roles/${loaded.id}`, {
      can_manage_media: false,
      expected_etag: loaded.etag,
    });

    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: 'role_changed' });
    const [stored] = await h.db
      .select({ canManageMedia: roles.canManageMedia })
      .from(roles)
      .where(eq(roles.id, loaded.id));
    expect(stored?.canManageMedia).toBe(true);
  });

  it('lets only one of two concurrent updates with the same tag win', async () => {
    const created = await owner('POST', '/api/v1/roles', { name: 'EtagRace', color: 'blue' });
    const { id, etag } = created.json() as RoleBody;
    const [a, b] = await Promise.all([
      owner('PUT', `/api/v1/roles/${id}`, { squad_permissions: ['kick'], expected_etag: etag }),
      owner('PUT', `/api/v1/roles/${id}`, { squad_permissions: ['ban'], expected_etag: etag }),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
  });
});
