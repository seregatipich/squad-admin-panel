import {
  alertEvents,
  auditLog,
  players,
  ROLE_EXPIRY_ALERT_RULE_ID,
  roleExpirySettings,
  roles,
} from '@squad/db/schema';
import { and, desc, eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { invalidateAllPermissionCaches } from '../../src/lib/rbac.js';
import { createSession } from '../../src/lib/sessions.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness, loginAsOwner } from './harness.js';

const OWNER_STEAM = testSteamId(917001);
const ASSIGNER_STEAM = testSteamId(917002);
const VIEWER_STEAM = testSteamId(917003);
const VIP_STEAM = testSteamId(917004);

const DAY_MS = 24 * 60 * 60 * 1000;

let h: IntegrationHarness;
let ownerCookie: string;
let assignerCookie: string;
let viewerCookie: string;
let vipRoleId: string;

async function loginAsSteam(steamId64: bigint, userAgent: string): Promise<string> {
  const [row] = await h.db
    .select({ id: players.id })
    .from(players)
    .where(eq(players.steamId64, steamId64))
    .limit(1);
  if (!row) throw new Error(`No player found for steamId64=${steamId64}`);
  invalidateAllPermissionCaches();
  const { token } = await createSession(h.db, h.redis, {
    playerId: row.id,
    ip: null,
    userAgent,
    ttlMs: 21_600_000,
  });
  return `__Host-sid=${token}`;
}

async function seedRoleWithPlayer(opts: {
  roleName: string;
  steamId64: bigint;
  canAssignRoles: boolean;
}): Promise<void> {
  const roleId = uuidv7();
  await h.db.insert(roles).values({
    id: roleId,
    name: opts.roleName,
    color: '#3366AA',
    panelAccess: true,
    canAssignRoles: opts.canAssignRoles,
  });
  const stub = `Player${String(opts.steamId64).slice(-4)}`;
  await h.db.insert(players).values({
    steamId64: opts.steamId64,
    canonicalName: stub,
    canonicalNameNormalized: stub.toLowerCase(),
    roleId,
  });
}

beforeAll(async () => {
  h = await buildIntegrationApp({ seedOwner: { steamId64: OWNER_STEAM } });
  await seedRoleWithPlayer({
    roleName: 'ExpiryAssigner',
    steamId64: ASSIGNER_STEAM,
    canAssignRoles: true,
  });
  await seedRoleWithPlayer({
    roleName: 'ExpiryViewer',
    steamId64: VIEWER_STEAM,
    canAssignRoles: false,
  });
  vipRoleId = uuidv7();
  await h.db.insert(roles).values({
    id: vipRoleId,
    name: 'ExpiryVip',
    color: '#AA6633',
    panelAccess: false,
  });
  await h.db.insert(players).values({
    steamId64: VIP_STEAM,
    canonicalName: 'ExpiryVipPlayer',
    canonicalNameNormalized: 'expiryvipplayer',
    roleId: vipRoleId,
    roleExpiresAt: new Date(Date.now() + 60 * DAY_MS),
  });
  ownerCookie = await loginAsOwner(h);
  assignerCookie = await loginAsSteam(ASSIGNER_STEAM, 'expiry-assigner');
  viewerCookie = await loginAsSteam(VIEWER_STEAM, 'expiry-viewer');
}, 60_000);

afterAll(async () => {
  invalidateAllPermissionCaches();
  await h.cleanup();
}, 60_000);

/** PUTs the reminder settings as `cookie`. */
function putRoleExpiry(cookie: string, payload: Record<string, unknown>) {
  return h.app.inject({
    method: 'PUT',
    url: '/api/v1/settings/role-expiry',
    headers: { cookie, 'content-type': 'application/json' },
    payload: JSON.stringify(payload),
  });
}

describeIfDb('role expiry reminders (VIPSUB-4, #170; settings #252)', () => {
  it('settings round-trip persists both settings with an audit row', async () => {
    const put = await putRoleExpiry(ownerCookie, { windows_days: [14, 5, 2], warn_in_game: false });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toMatchObject({ windows_days: [14, 5, 2], warn_in_game: false });

    const get = await h.app.inject({
      method: 'GET',
      url: '/api/v1/settings/role-expiry',
      headers: { cookie: ownerCookie },
    });
    expect(get.statusCode).toBe(200);
    expect(get.json()).toMatchObject({ windows_days: [14, 5, 2], warn_in_game: false });

    const [row] = await h.db.select().from(roleExpirySettings).where(eq(roleExpirySettings.id, 1));
    expect(row).toMatchObject({ windowsDays: [14, 5, 2], warnInGame: false });

    const [audit] = await h.db
      .select({
        targetId: auditLog.targetId,
        before: auditLog.beforeSnapshot,
        after: auditLog.afterSnapshot,
      })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.actionType, 'role_expiry.settings.update'),
          eq(auditLog.targetType, 'role_expiry_settings'),
        ),
      )
      .orderBy(desc(auditLog.id))
      .limit(1);
    expect(audit?.targetId).toBe('1');
    expect(audit?.before).toMatchObject({ windows_days: [7, 3, 1], warn_in_game: true });
    expect(audit?.after).toMatchObject({ windows_days: [14, 5, 2], warn_in_game: false });

    // Restore the defaults for the cases below.
    const restore = await putRoleExpiry(ownerCookie, {
      windows_days: [7, 3, 1],
      warn_in_game: true,
    });
    expect(restore.statusCode).toBe(200);
  });

  it('rejects out-of-range windows and an empty update', async () => {
    for (const payload of [
      { windows_days: [0] },
      { windows_days: [91] },
      { windows_days: [] },
      { windows_days: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
      {},
    ]) {
      const put = await putRoleExpiry(ownerCookie, payload);
      expect(put.statusCode, JSON.stringify(payload)).toBe(400);
    }
  });

  it('lets a role assigner edit the settings and refuses a viewer without user:manage_roles', async () => {
    const viewerGet = await h.app.inject({
      method: 'GET',
      url: '/api/v1/settings/role-expiry',
      headers: { cookie: viewerCookie },
    });
    expect(viewerGet.statusCode).toBe(200);
    expect((await putRoleExpiry(viewerCookie, { warn_in_game: true })).statusCode).toBe(403);
    expect((await putRoleExpiry(assignerCookie, { warn_in_game: true })).statusCode).toBe(200);
  });

  it('role_expiring alert events hidden from users without can_assign_roles and visible to those with it', async () => {
    const expiresAt = new Date(Date.now() + 5 * DAY_MS);
    await h.db.insert(alertEvents).values({
      ruleId: ROLE_EXPIRY_ALERT_RULE_ID,
      severity: 'info',
      payload: {
        event_kind: 'role_expiring',
        player_id: uuidv7(),
        player_name: 'ExpiryVipPlayer',
        role_id: vipRoleId,
        role_name: 'ExpiryVip',
        expires_at: expiresAt.toISOString(),
        window_days: 7,
      },
    });

    const forAssigner = await h.app.inject({
      method: 'GET',
      url: '/api/v1/alerts?limit=200',
      headers: { cookie: assignerCookie },
    });
    expect(forAssigner.statusCode).toBe(200);
    const assignerRows = forAssigner.json() as Array<{ rule_type: string | null }>;
    expect(assignerRows.some((row) => row.rule_type === 'role_expiring')).toBe(true);

    const forViewer = await h.app.inject({
      method: 'GET',
      url: '/api/v1/alerts?limit=200',
      headers: { cookie: viewerCookie },
    });
    expect(forViewer.statusCode).toBe(200);
    const viewerRows = forViewer.json() as Array<{ rule_type: string | null }>;
    expect(viewerRows.some((row) => row.rule_type === 'role_expiring')).toBe(false);
  });

  it('system rule cannot be mutated (409 system_rule_immutable)', async () => {
    const put = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/alert-rules/${ROLE_EXPIRY_ALERT_RULE_ID}`,
      headers: { cookie: ownerCookie, 'content-type': 'application/json' },
      payload: JSON.stringify({ enabled: false }),
    });
    expect(put.statusCode).toBe(409);
    expect((put.json() as Record<string, unknown>).error).toBe('system_rule_immutable');

    const del = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/alert-rules/${ROLE_EXPIRY_ALERT_RULE_ID}`,
      headers: { cookie: ownerCookie },
    });
    expect(del.statusCode).toBe(409);
    expect((del.json() as Record<string, unknown>).error).toBe('system_rule_immutable');
  });

  it('role_expiring cannot be created through the API', async () => {
    const post = await h.app.inject({
      method: 'POST',
      url: '/api/v1/alert-rules',
      headers: { cookie: ownerCookie, 'content-type': 'application/json' },
      payload: JSON.stringify({ name: 'Manual expiry', type: 'role_expiring' }),
    });
    expect(post.statusCode).toBe(400);
  });
});
