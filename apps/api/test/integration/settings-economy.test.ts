import { economySettings, players, roles } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { invalidateAllPermissionCaches } from '../../src/lib/rbac.js';
import { createSession } from '../../src/lib/sessions.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import {
  assertAuditRow,
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from './harness.js';

const OWNER_STEAM = testSteamId(163001);
const MANAGER_STEAM = testSteamId(163002);
const VIEWER_STEAM = testSteamId(163003);
const OUTSIDER_STEAM = testSteamId(163004);

let h: IntegrationHarness;
let ownerCookie: string;
let managerCookie: string;
let viewerCookie: string;
let outsiderCookie: string;

async function seedRoleWithPlayer(opts: {
  roleName: string;
  steamId64: bigint;
  panelAccess: boolean;
  canManageEconomy: boolean;
}): Promise<void> {
  const roleId = uuidv7();
  await h.db.insert(roles).values({
    id: roleId,
    name: opts.roleName,
    color: '#3366AA',
    panelAccess: opts.panelAccess,
    canManageEconomy: opts.canManageEconomy,
  });
  const stub = `Player${String(opts.steamId64).slice(-4)}`;
  await h.db.insert(players).values({
    steamId64: opts.steamId64,
    canonicalName: stub,
    canonicalNameNormalized: stub.toLowerCase(),
    roleId,
  });
}

async function loginAsSteam(steamId64: bigint): Promise<string> {
  const [row] = await h.db
    .select({ id: players.id })
    .from(players)
    .where(eq(players.steamId64, steamId64))
    .limit(1);
  if (!row) throw new Error(`No player for steamId64=${steamId64}`);
  invalidateAllPermissionCaches();
  const { token } = await createSession(h.db, h.redis, {
    playerId: row.id,
    ip: null,
    userAgent: 'econ3-test',
    ttlMs: 21_600_000,
  });
  return `__Host-sid=${token}`;
}

beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: OWNER_STEAM, canonicalName: 'EconOwner' },
    bridge: makeFakeBridge(),
  });
  ownerCookie = await loginAsOwner(h);
  await seedRoleWithPlayer({
    roleName: 'EconManager',
    steamId64: MANAGER_STEAM,
    panelAccess: true,
    canManageEconomy: true,
  });
  await seedRoleWithPlayer({
    roleName: 'EconViewer',
    steamId64: VIEWER_STEAM,
    panelAccess: true,
    canManageEconomy: false,
  });
  await seedRoleWithPlayer({
    roleName: 'EconOutsider',
    steamId64: OUTSIDER_STEAM,
    panelAccess: false,
    canManageEconomy: false,
  });
  managerCookie = await loginAsSteam(MANAGER_STEAM);
  viewerCookie = await loginAsSteam(VIEWER_STEAM);
  outsiderCookie = await loginAsSteam(OUTSIDER_STEAM);
});

afterAll(async () => {
  await h.cleanup();
});

describeIfDb('GET /api/v1/settings/economy', () => {
  it('returns defaults on first load for an owner', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/settings/economy',
      headers: { cookie: ownerCookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.k_online).toBe(1);
    expect(body.k_boost).toBe(2);
    expect(body.economy_enabled).toBe(false);
    expect(body.privilege_costs).toEqual({});
  });

  it('exposes no seeding reward settings (#206)', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/settings/economy',
      headers: { cookie: ownerCookie },
    });
    expect(Object.keys(res.json()).sort()).toEqual([
      'economy_enabled',
      'k_boost',
      'k_online',
      'privilege_costs',
      'updated_at',
      'updated_by_player_id',
      'vip_expiry_warn_in_game',
      'vip_expiry_windows_days',
    ]);
  });

  it('allows a panel viewer without can_manage_economy to read', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/settings/economy',
      headers: { cookie: viewerCookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().economy_enabled).toBe(false);
  });

  it('rejects a user without panel access', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/settings/economy',
      headers: { cookie: outsiderCookie },
    });
    expect(res.statusCode).toBe(401);
  });

  it('rejects an unauthenticated request', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/settings/economy' });
    expect(res.statusCode).toBe(401);
  });
});

describeIfDb('PUT /api/v1/settings/economy', () => {
  it('rejects a panel viewer without can_manage_economy with 403', async () => {
    const res = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/settings/economy',
      headers: { cookie: viewerCookie },
      payload: { k_boost: 5 },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().required).toBe('can_manage_economy');
  });

  it('persists changes and writes an audit row with before/after', async () => {
    const res = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/settings/economy',
      headers: { cookie: managerCookie },
      payload: {
        k_online: 1.5,
        k_boost: 4,
        economy_enabled: true,
        privilege_costs: { 'vip-gold': { days: 30, price: 500 } },
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.k_online).toBe(1.5);
    expect(body.k_boost).toBe(4);
    expect(body.economy_enabled).toBe(true);
    expect(body.privilege_costs).toEqual({ 'vip-gold': { days: 30, price: 500 } });
    expect(body.updated_at).toBeTruthy();

    const persisted = await h.db
      .select()
      .from(economySettings)
      .where(eq(economySettings.id, 1))
      .limit(1);
    expect(persisted[0]?.kBoost).toBe(4);
    expect(persisted[0]?.economyEnabled).toBe(true);

    const audit = await assertAuditRow(h, {
      action: 'economy.settings.update',
      resource: 'economy_settings',
      targetId: '1',
    });
    expect((audit.beforeSnapshot as { k_boost: number }).k_boost).toBe(2);
    expect((audit.afterSnapshot as { k_boost: number }).k_boost).toBe(4);
  });

  it('applies a partial update without touching untouched fields', async () => {
    const res = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/settings/economy',
      headers: { cookie: managerCookie },
      payload: { k_online: 3 },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.k_online).toBe(3);
    expect(body.k_boost).toBe(4);
    expect(body.economy_enabled).toBe(true);
  });

  it('caps the privilege_costs catalog so the dead config cannot bloat the row (#349)', async () => {
    const catalog = (size: number) =>
      Object.fromEntries(
        Array.from({ length: size }, (_, i) => [`tier-${i}`, { days: 30, price: 100 }]),
      );
    const tooMany = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/settings/economy',
      headers: { cookie: managerCookie },
      payload: { privilege_costs: catalog(51) },
    });
    expect(tooMany.statusCode).toBe(400);

    const atCap = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/settings/economy',
      headers: { cookie: managerCookie },
      payload: { privilege_costs: catalog(50) },
    });
    expect(atCap.statusCode).toBe(200);
    expect(Object.keys(atCap.json().privilege_costs)).toHaveLength(50);
  });

  it('rejects a negative coefficient with 400', async () => {
    const res = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/settings/economy',
      headers: { cookie: managerCookie },
      payload: { k_online: -1 },
    });
    expect(res.statusCode).toBe(400);
  });

  it('rejects an empty update with 400', async () => {
    const res = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/settings/economy',
      headers: { cookie: managerCookie },
      payload: {},
    });
    expect(res.statusCode).toBe(400);
  });
});

describeIfDb('economy settings cache', () => {
  const readEconomyEnabled = async (): Promise<boolean> => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { cookie: ownerCookie },
    });
    expect(res.statusCode).toBe(200);
    return res.json().economy_enabled;
  };

  it('serves /me from a cache that a settings save invalidates at once', async () => {
    const before = await readEconomyEnabled();

    // A write made behind the API's back stays invisible until the TTL runs
    // out: /me no longer queries the singleton on every request.
    await h.db
      .update(economySettings)
      .set({ economyEnabled: !before })
      .where(eq(economySettings.id, 1));
    expect(await readEconomyEnabled()).toBe(before);

    // A save through the route is visible to the very next request.
    const saved = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/settings/economy',
      headers: { cookie: ownerCookie },
      payload: { economy_enabled: !before },
    });
    expect(saved.statusCode).toBe(200);
    expect(await readEconomyEnabled()).toBe(!before);

    await h.app.inject({
      method: 'PUT',
      url: '/api/v1/settings/economy',
      headers: { cookie: ownerCookie },
      payload: { economy_enabled: before },
    });
    expect(await readEconomyEnabled()).toBe(before);
  });
});
