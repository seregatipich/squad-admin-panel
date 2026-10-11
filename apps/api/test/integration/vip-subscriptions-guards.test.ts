import { economySettings, players, roles, vipSubscriptions, vipTiers } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { invalidateEconomySettingsCache } from '../../src/lib/economy-settings.js';
import { invalidateAllPermissionCaches } from '../../src/lib/rbac.js';
import { createSession } from '../../src/lib/sessions.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness, loginAsOwner } from './harness.js';

/**
 * Refusals around VIP purchases and subscription grants that
 * `vip-subscriptions.test.ts` does not reach: an administrator who can assign
 * roles but does not manage the economy, the disabled economy module on the
 * one-off purchase and on the admin grant, and a grant for an unknown player.
 */

let h: IntegrationHarness;
let tierId: string;
let assignerCookie: string;
let targetPlayerId: string;

async function sessionFor(playerId: string, scope?: 'self_service'): Promise<string> {
  invalidateAllPermissionCaches();
  const { token } = await createSession(h.db, h.redis, {
    playerId,
    ip: null,
    userAgent: 'vip-subscriptions-guards-test',
    ttlMs: 21_600_000,
    ...(scope ? { scope } : {}),
  });
  return `__Host-sid=${token}`;
}

async function seedPlayer(steam: number, name: string, roleId: string | null): Promise<string> {
  const [row] = await h.db
    .insert(players)
    .values({
      steamId64: testSteamId(steam),
      canonicalName: name,
      canonicalNameNormalized: name.toLowerCase(),
      roleId,
    })
    .returning({ id: players.id });
  if (!row) throw new Error(`failed to seed ${name}`);
  return row.id;
}

async function setEconomyEnabled(enabled: boolean): Promise<void> {
  await h.db
    .update(economySettings)
    .set({ economyEnabled: enabled })
    .where(eq(economySettings.id, 1));
  invalidateEconomySettingsCache(h.db);
}

describeIfDb('VIP purchase and grant guards', () => {
  beforeAll(async () => {
    h = await buildIntegrationApp({ seedOwner: { steamId64: testSteamId(189000) } });
    await setEconomyEnabled(true);

    const vipRoleId = uuidv7();
    const assignerRoleId = uuidv7();
    await h.db.insert(roles).values([
      { id: vipRoleId, name: 'VipGuardsVip', panelAccess: false },
      {
        id: assignerRoleId,
        name: 'VipGuardsAssigner',
        panelAccess: true,
        canAssignRoles: true,
        canManageEconomy: false,
      },
    ]);
    tierId = uuidv7();
    await h.db.insert(vipTiers).values({
      id: tierId,
      name: 'VipGuards Tier',
      roleId: vipRoleId,
      defaultDays: 30,
      priceBonuses: 10,
    });
    targetPlayerId = await seedPlayer(189001, 'VipGuardsTarget', null);
    const assignerId = await seedPlayer(189002, 'VipGuardsAssigner', assignerRoleId);
    assignerCookie = await sessionFor(assignerId);
  });

  afterEach(async () => {
    await setEconomyEnabled(true);
  });

  afterAll(async () => {
    await h?.cleanup();
  });

  it('refuses a grant from an administrator who does not manage the economy', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/players/${targetPlayerId}/subscriptions`,
      headers: { cookie: assignerCookie },
      payload: { tier_id: tierId },
    });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'forbidden', required: 'can_manage_economy' });
    const subscriptions = await h.db
      .select()
      .from(vipSubscriptions)
      .where(eq(vipSubscriptions.playerId, targetPlayerId));
    expect(subscriptions).toEqual([]);
  });

  it('answers 409 economy_disabled on the admin grant while the economy module is off', async () => {
    await setEconomyEnabled(false);

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/players/${targetPlayerId}/subscriptions`,
      headers: { cookie: await loginAsOwner(h) },
      payload: { tier_id: tierId },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'economy_disabled' });
  });

  it('answers 409 economy_disabled on a self-service purchase while the economy module is off', async () => {
    await setEconomyEnabled(false);
    const buyerId = await seedPlayer(189003, 'VipGuardsBuyer', null);

    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/me/purchases',
      headers: { cookie: await sessionFor(buyerId, 'self_service') },
      payload: { tier_id: tierId },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'economy_disabled' });
    const [buyer] = await h.db.select().from(players).where(eq(players.id, buyerId));
    expect(buyer?.roleId).toBeNull();
  });

  it('answers 404 player_not_found when granting a subscription to an unknown player', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/players/${uuidv7()}/subscriptions`,
      headers: { cookie: await loginAsOwner(h) },
      payload: { tier_id: tierId },
    });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'player_not_found' });
  });
});
