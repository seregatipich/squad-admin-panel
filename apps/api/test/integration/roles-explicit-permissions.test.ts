import { rolePermissions, roles } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { invalidatePermissionCache } from '../../src/lib/rbac.js';
import { createSession } from '../../src/lib/sessions.js';
import { auditLogMark, expectAuditRowSince } from '../helpers/audit-since.js';
import { seedPlayer, seedRole } from '../helpers/seed.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness } from './harness.js';

/**
 * Explicit-permissions roles (#205): `explicit_permissions` and `panel_permissions` on
 * `POST/PUT /api/v1/roles`. The rbac derivation itself is pinned by
 * `rbac-explicit-permissions.test.ts`; this file covers persistence, validation, the privilege
 * ceiling and the audit trail.
 */

const TRAINEE = ['events:view', 'player:view', 'server:view'];

interface RoleResponse {
  id: string;
  etag: string;
  explicit_permissions: boolean;
  panel_permissions: string[];
}

async function loginAs(harness: IntegrationHarness, playerId: string): Promise<string> {
  invalidatePermissionCache(playerId);
  const { token } = await createSession(harness.db, harness.redis, {
    playerId,
    ip: null,
    userAgent: 'roles-explicit-permissions-test',
    ttlMs: 21_600_000,
  });
  return `__Host-sid=${token}`;
}

let h: IntegrationHarness;
let ownerCookie: string;
let editorCookie: string;

async function createRole(
  cookie: string,
  name: string,
  extra: Record<string, unknown> = {},
): Promise<{ statusCode: number; body: RoleResponse & { error?: string } }> {
  const res = await h.app.inject({
    method: 'POST',
    url: '/api/v1/roles',
    headers: { cookie },
    payload: { name, color: 'neutral', panel_access: true, ...extra },
  });
  return { statusCode: res.statusCode, body: res.json() };
}

describeIfDb('roles API: explicit permissions', () => {
  beforeAll(async () => {
    h = await buildIntegrationApp({ seedOwner: { steamId64: testSteamId(205000) } });
    ownerCookie = await loginAs(h, h.seed.ownerPlayerId!);
    // A role editor in explicit mode: it holds player:view, but not events:view or server:view.
    const editorRoleId = await seedRole(h.db, {
      panelAccess: true,
      canEditRoles: true,
      explicitPermissions: true,
    });
    await h.db.insert(rolePermissions).values(
      ['role:create', 'role:edit', 'role:view', 'player:view'].map((permissionKey) => ({
        roleId: editorRoleId,
        permissionKey,
      })),
    );
    const editor = await seedPlayer(h.db, { name: 'Explicit Editor', roleId: editorRoleId });
    editorCookie = await loginAs(h, editor);
  });

  afterAll(async () => {
    await h?.cleanup();
  });

  it('creates an explicit role with its keys, returns them and audits the create', async () => {
    const mark = await auditLogMark(h.db);
    const created = await createRole(ownerCookie, 'Explicit Trainee', {
      explicit_permissions: true,
      panel_permissions: [...TRAINEE, 'player:view'],
    });

    expect(created.statusCode).toBe(201);
    expect(created.body.explicit_permissions).toBe(true);
    expect([...created.body.panel_permissions].sort()).toEqual(TRAINEE);
    const stored = await h.db
      .select({ key: rolePermissions.permissionKey })
      .from(rolePermissions)
      .where(eq(rolePermissions.roleId, created.body.id));
    expect(stored.map((row) => row.key).sort()).toEqual(TRAINEE);

    const read = await h.app.inject({
      method: 'GET',
      url: `/api/v1/roles/${created.body.id}`,
      headers: { cookie: ownerCookie },
    });
    expect(read.json<RoleResponse>()).toMatchObject({
      explicit_permissions: true,
      panel_permissions: TRAINEE,
    });
    await expectAuditRowSince(h.db, mark, { action: 'role.create', resource: 'role' });
  });

  it('keeps a role without the mode as it was: derived, no keys', async () => {
    const created = await createRole(ownerCookie, 'Derived As Before');
    expect(created.statusCode).toBe(201);
    expect(created.body.explicit_permissions).toBe(false);
    expect(created.body.panel_permissions).toEqual([]);
  });

  it('updates the keys and the mode, changes the etag and audits the update', async () => {
    const created = await createRole(ownerCookie, 'Explicit Update', {
      explicit_permissions: true,
      panel_permissions: ['player:view'],
    });
    const mark = await auditLogMark(h.db);

    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/roles/${created.body.id}`,
      headers: { cookie: ownerCookie },
      payload: { expected_etag: created.body.etag, panel_permissions: TRAINEE },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json<RoleResponse>().panel_permissions).toEqual(TRAINEE);
    expect(res.json<RoleResponse>().etag).not.toBe(created.body.etag);
    await expectAuditRowSince(h.db, mark, { action: 'role.update', resource: 'role' });

    const off = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/roles/${created.body.id}`,
      headers: { cookie: ownerCookie },
      payload: { expected_etag: res.json<RoleResponse>().etag, explicit_permissions: false },
    });
    expect(off.statusCode).toBe(200);
    expect(off.json<RoleResponse>().explicit_permissions).toBe(false);
  });

  it('clears the keys with an empty list and leaves them alone when the field is absent', async () => {
    const created = await createRole(ownerCookie, 'Explicit Clear', {
      explicit_permissions: true,
      panel_permissions: TRAINEE,
    });
    const untouched = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/roles/${created.body.id}`,
      headers: { cookie: ownerCookie },
      payload: { expected_etag: created.body.etag, description: 'only the text' },
    });
    expect(untouched.json<RoleResponse>().panel_permissions).toEqual(TRAINEE);

    const cleared = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/roles/${created.body.id}`,
      headers: { cookie: ownerCookie },
      payload: { expected_etag: untouched.json<RoleResponse>().etag, panel_permissions: [] },
    });
    expect(cleared.json<RoleResponse>().panel_permissions).toEqual([]);
  });

  it('refuses unknown keys and keys on a role that is not in explicit mode', async () => {
    const unknown = await createRole(ownerCookie, 'Explicit Unknown', {
      explicit_permissions: true,
      panel_permissions: ['server:fly'],
    });
    expect(unknown.statusCode).toBe(400);

    const noMode = await createRole(ownerCookie, 'Explicit NoMode', {
      panel_permissions: ['player:view'],
    });
    expect(noMode.statusCode).toBe(400);
    expect(noMode.body.error).toBe('panel_permissions_require_explicit_permissions');
    const stored = await h.db.select().from(roles).where(eq(roles.name, 'Explicit NoMode'));
    expect(stored).toEqual([]);

    const derived = await createRole(ownerCookie, 'Explicit NoModeUpdate');
    const update = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/roles/${derived.body.id}`,
      headers: { cookie: ownerCookie },
      payload: { expected_etag: derived.body.etag, panel_permissions: ['player:view'] },
    });
    expect(update.statusCode).toBe(400);
  });

  it('refuses a stale etag when only the keys changed', async () => {
    const created = await createRole(ownerCookie, 'Explicit Etag', {
      explicit_permissions: true,
      panel_permissions: ['player:view'],
    });
    await h.db
      .insert(rolePermissions)
      .values({ roleId: created.body.id, permissionKey: 'events:view' });

    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/roles/${created.body.id}`,
      headers: { cookie: ownerCookie },
      payload: { expected_etag: created.body.etag, description: 'late' },
    });
    expect(res.statusCode).toBe(409);
  });

  it('stops an editor from granting a key they do not hold', async () => {
    const refused = await createRole(editorCookie, 'Explicit Beyond', {
      explicit_permissions: true,
      panel_permissions: ['player:view', 'events:view'],
    });

    expect(refused.statusCode).toBe(403);
    expect(refused.body).toMatchObject({ error: 'role_exceeds_actor_permissions' });
    const stored = await h.db.select().from(roles).where(eq(roles.name, 'Explicit Beyond'));
    expect(stored).toEqual([]);

    const allowed = await createRole(editorCookie, 'Explicit Within', {
      explicit_permissions: true,
      panel_permissions: ['player:view'],
    });
    expect(allowed.statusCode).toBe(201);
  });
});
