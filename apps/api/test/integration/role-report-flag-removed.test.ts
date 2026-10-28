import { players, roleSquadPermissions, roles } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { invalidateAllPermissionCaches } from '../../src/lib/rbac.js';
import { createSession } from '../../src/lib/sessions.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness, makeFakeBridge } from './harness.js';

const OWNER_STEAM = testSteamId(800101);

let h: IntegrationHarness;

async function ownerCookie(): Promise<string> {
  const [row] = await h.db
    .select({ id: players.id })
    .from(players)
    .where(eq(players.steamId64, OWNER_STEAM))
    .limit(1);
  if (!row) throw new Error(`No player found for steamId64=${OWNER_STEAM}`);
  const { token } = await createSession(h.db, h.redis, {
    playerId: row.id,
    ip: null,
    userAgent: 'role-report-flag-removed-test',
    ttlMs: 21_600_000,
  });
  return `__Host-sid=${token}`;
}

beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: OWNER_STEAM },
    bridge: makeFakeBridge(),
  });
}, 60_000);

afterAll(async () => {
  invalidateAllPermissionCaches();
  await h.cleanup();
}, 60_000);

describeIfDb('role flag can_handle_reports removed', () => {
  it('GET /api/v1/me has no can_handle_reports', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { cookie: await ownerCookie() },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).not.toHaveProperty('can_handle_reports');
  });

  it('a created role has no can_handle_reports and ignores it in the body', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/roles',
      headers: { cookie: await ownerCookie(), 'content-type': 'application/json' },
      payload: JSON.stringify({
        name: `no-reports-flag-${Date.now()}`,
        color: '#123456',
        squad_permissions: [],
        panel_access: false,
        can_handle_reports: true,
      }),
    });
    expect(res.statusCode).toBe(201);
    const created = res.json() as { id: string };
    const { id } = created;
    expect(created).not.toHaveProperty('can_handle_reports');

    await h.db.delete(roleSquadPermissions).where(eq(roleSquadPermissions.roleId, id));
    await h.db.delete(roles).where(eq(roles.id, id));
  });
});
