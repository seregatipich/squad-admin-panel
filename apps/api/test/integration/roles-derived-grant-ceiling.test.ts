import { players, roles } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { invalidatePermissionCache } from '../../src/lib/rbac.js';
import { createSession } from '../../src/lib/sessions.js';
import { currentRoleEtag } from '../helpers/role-etag.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness } from './harness.js';

/**
 * The flag-level privilege ceiling lists the capabilities a role body grants;
 * `can_manage_infrastructure` is not among them, yet it derives the host and
 * server-lifecycle permission keys. The second guard, `checkGrantsWithinActor`,
 * compares the keys a proposed role derives with the actor's own, so a role
 * editor without infrastructure rights must be refused on create and on update
 * even though the ceiling lets the body through.
 */

let h: IntegrationHarness;
let editorCookie: string;

describeIfDb('role create/update refuse derived permissions the actor lacks', () => {
  beforeAll(async () => {
    h = await buildIntegrationApp({ seedOwner: { steamId64: testSteamId(188600) } });
    const editorRoleId = uuidv7();
    await h.db.insert(roles).values({
      id: editorRoleId,
      name: 'Derived Ceiling Editor',
      color: 'neutral',
      panelAccess: true,
      canEditRoles: true,
    });
    const [editor] = await h.db
      .insert(players)
      .values({
        steamId64: testSteamId(188601),
        canonicalName: 'Derived Ceiling Editor',
        canonicalNameNormalized: 'derived ceiling editor',
        roleId: editorRoleId,
      })
      .returning({ id: players.id });
    if (!editor) throw new Error('editor seed failed');
    invalidatePermissionCache(editor.id);
    const { token } = await createSession(h.db, h.redis, {
      playerId: editor.id,
      ip: null,
      userAgent: 'roles-derived-grant-ceiling-test',
      ttlMs: 21_600_000,
    });
    editorCookie = `__Host-sid=${token}`;
  });

  afterAll(async () => {
    await h?.cleanup();
  });

  it('refuses POST /roles that sets can_manage_infrastructure and stores no role', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/roles',
      headers: { cookie: editorCookie },
      payload: {
        name: 'Derived Ceiling Infra',
        color: 'neutral',
        panel_access: true,
        can_manage_infrastructure: true,
      },
    });

    expect(res.statusCode).toBe(403);
    const body = res.json<{ error: string; missing: string[] }>();
    expect(body.error).toBe('role_exceeds_actor_permissions');
    expect(body.missing).toContain('permission:host:manage');
    const stored = await h.db.select().from(roles).where(eq(roles.name, 'Derived Ceiling Infra'));
    expect(stored).toEqual([]);
  });

  it('refuses PUT /roles/:id that turns on can_manage_infrastructure and keeps the role as it was', async () => {
    const [plain] = await h.db
      .insert(roles)
      .values({ id: uuidv7(), name: 'Derived Ceiling Plain', color: 'neutral', panelAccess: true })
      .returning({ id: roles.id });
    if (!plain) throw new Error('role seed failed');

    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/roles/${plain.id}`,
      headers: { cookie: editorCookie },
      payload: {
        expected_etag: await currentRoleEtag(h, plain.id),
        can_manage_infrastructure: true,
      },
    });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: 'role_exceeds_actor_permissions' });
    const [after] = await h.db.select().from(roles).where(eq(roles.id, plain.id));
    expect(after?.canManageInfrastructure).toBe(false);
  });

  it('still lets the same editor create and edit a role within its own permissions', async () => {
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/roles',
      headers: { cookie: editorCookie },
      payload: { name: 'Derived Ceiling Harmless', color: 'neutral', panel_access: true },
    });
    expect(created.statusCode).toBe(201);

    const updated = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/roles/${created.json<{ id: string }>().id}`,
      headers: { cookie: editorCookie },
      payload: {
        description: 'edited by the editor',
        expected_etag: created.json<{ etag: string }>().etag,
      },
    });
    expect(updated.statusCode).toBe(200);
  });
});
