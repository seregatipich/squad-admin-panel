import { economySettings, players, roles } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { invalidatePermissionCache } from '../../src/lib/rbac.js';
import { createSession } from '../../src/lib/sessions.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness, loginAsOwner } from './harness.js';

/**
 * The seed-reward settings hand a role to players, so changing them needs
 * `can_edit_roles` on top of the economy rights: an economy manager who cannot
 * edit roles may tune coefficients but must not pick the reward role or its
 * threshold, and a mixed request is refused as a whole.
 */

const ECONOMY_ONLY_STEAM = testSteamId(188800);
const ECONOMY_AND_ROLES_STEAM = testSteamId(188801);

let h: IntegrationHarness;
let economyOnlyCookie: string;
let economyAndRolesCookie: string;
let rewardRoleId: string;

async function cookieFor(
  steam: bigint,
  flags: { canManageEconomy: boolean; canEditRoles: boolean },
): Promise<string> {
  const roleId = uuidv7();
  await h.db.insert(roles).values({
    id: roleId,
    name: `SeedGuard-${roleId}`,
    color: 'neutral',
    panelAccess: true,
    ...flags,
  });
  const [player] = await h.db
    .insert(players)
    .values({
      steamId64: steam,
      canonicalName: `SeedGuard ${steam}`,
      canonicalNameNormalized: `seedguard ${steam}`,
      roleId,
    })
    .returning({ id: players.id });
  if (!player) throw new Error('player seed failed');
  invalidatePermissionCache(player.id);
  const { token } = await createSession(h.db, h.redis, {
    playerId: player.id,
    ip: null,
    userAgent: 'seed-reward-guard-test',
    ttlMs: 21_600_000,
  });
  return `__Host-sid=${token}`;
}

function put(cookie: string, payload: Record<string, unknown>) {
  return h.app.inject({
    method: 'PUT',
    url: '/api/v1/settings/economy',
    headers: { cookie },
    payload,
  });
}

describeIfDb('PUT /api/v1/settings/economy seed reward guard', () => {
  beforeAll(async () => {
    h = await buildIntegrationApp({ seedOwner: { steamId64: testSteamId(188799) } });
    economyOnlyCookie = await cookieFor(ECONOMY_ONLY_STEAM, {
      canManageEconomy: true,
      canEditRoles: false,
    });
    economyAndRolesCookie = await cookieFor(ECONOMY_AND_ROLES_STEAM, {
      canManageEconomy: true,
      canEditRoles: true,
    });
    rewardRoleId = uuidv7();
    await h.db.insert(roles).values({
      id: rewardRoleId,
      name: `SeedGuardReward-${rewardRoleId}`,
      color: 'neutral',
      panelAccess: false,
    });
  });

  afterAll(async () => {
    await h?.cleanup();
  });

  it('refuses a seed reward role change without can_edit_roles and stores nothing', async () => {
    const res = await put(economyOnlyCookie, {
      seed_reward_role_id: rewardRoleId,
      seed_reward_threshold_hours_per_month: 10,
    });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'forbidden', required: 'can_edit_roles' });
    const rows = await h.db.select().from(economySettings).where(eq(economySettings.id, 1));
    expect(rows[0]?.seedRewardRoleId ?? null).toBeNull();
  });

  it('refuses a threshold-only change without can_edit_roles', async () => {
    const res = await put(economyOnlyCookie, { seed_reward_threshold_hours_per_month: 10 });

    expect(res.statusCode).toBe(403);
    expect(res.json().required).toBe('can_edit_roles');
  });

  it('refuses a request mixing an economy change with a seed reward change, applying neither', async () => {
    const res = await put(economyOnlyCookie, { k_online: 7, seed_reward_role_id: rewardRoleId });

    expect(res.statusCode).toBe(403);
    const rows = await h.db.select().from(economySettings).where(eq(economySettings.id, 1));
    expect(rows[0]?.kOnline).not.toBe(7);
  });

  it('still lets the same manager change economy coefficients', async () => {
    const res = await put(economyOnlyCookie, { k_online: 3 });

    expect(res.statusCode).toBe(200);
    expect(res.json().k_online).toBe(3);
  });

  it('lets a role holding both rights set the seed reward', async () => {
    const res = await put(economyAndRolesCookie, {
      seed_reward_role_id: rewardRoleId,
      seed_reward_threshold_hours_per_month: 10,
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ seed_reward_role_id: rewardRoleId });
  });

  it('answers 422 seed_reward_role_not_found for a role id that does not exist', async () => {
    const res = await put(await loginAsOwner(h), {
      seed_reward_role_id: uuidv7(),
      seed_reward_threshold_hours_per_month: 10,
    });

    expect(res.statusCode).toBe(422);
    expect(res.json()).toEqual({ error: 'seed_reward_role_not_found' });
  });
});
