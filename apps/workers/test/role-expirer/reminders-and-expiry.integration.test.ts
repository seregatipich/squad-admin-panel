import { randomInt, randomUUID } from 'node:crypto';
import {
  auditLog,
  createDatabaseClient,
  players,
  roles,
  vipSubscriptions,
  vipTiers,
} from '@squad/db';
import { eq, inArray } from 'drizzle-orm';
import type Redis from 'ioredis';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { createRoleExpiryReminderDeps } from '../../src/role-expirer/reminders.js';
import { expireSubscription } from '../../src/role-expirer/renewal.js';

const DATABASE_URL = process.env.DATABASE_URL;
const db = DATABASE_URL ? createDatabaseClient(DATABASE_URL) : null;

const DAY_MS = 86_400_000;
const NOW = new Date('2031-05-10T12:00:00.000Z');
const ROLE_EXPIRES_AT = new Date(NOW.getTime() + 2 * DAY_MS);

const roleId = randomUUID();
const tierId = randomUUID();
const subscriberId = randomUUID();
const plainId = randomUUID();
const subscriptionId = randomUUID();
const steamBase = 76561198915700000n + BigInt(randomInt(1, 100_000) * 10);
const steams = [steamBase, steamBase + 1n];

beforeAll(async () => {
  if (!db) return;
  await db.insert(roles).values({ id: roleId, name: `ReminderVip-${roleId}` });
  await db.insert(vipTiers).values({
    id: tierId,
    name: `Reminder Tier ${tierId}`,
    roleId,
    defaultDays: 30,
    priceBonuses: 100,
  });
  await db.insert(players).values([
    {
      id: subscriberId,
      steamId64: steamBase,
      canonicalName: 'Подписчик с автопродлением',
      canonicalNameNormalized: 'подписчик с автопродлением',
      roleId,
      roleExpiresAt: ROLE_EXPIRES_AT,
    },
    {
      id: plainId,
      steamId64: steamBase + 1n,
      canonicalName: 'Разовый VIP',
      canonicalNameNormalized: 'разовый vip',
      roleId,
      roleExpiresAt: ROLE_EXPIRES_AT,
    },
  ]);
  await db.insert(vipSubscriptions).values({
    id: subscriptionId,
    playerId: subscriberId,
    tierId,
    status: 'active',
    renewsEveryDays: 30,
    priceBonuses: 100,
    nextRenewalAt: ROLE_EXPIRES_AT,
  });
});

afterAll(async () => {
  if (!db) return;
  await db.delete(vipSubscriptions).where(eq(vipSubscriptions.tierId, tierId));
  await db.delete(players).where(inArray(players.steamId64, steams));
  await db.delete(vipTiers).where(eq(vipTiers.id, tierId));
  await db.delete(roles).where(eq(roles.id, roleId));
  await db.$client.end();
});

describeIfDb('VIP expiry reminders against a real database', () => {
  it('does not remind about a grant an active subscription is about to renew', async () => {
    if (!db) throw new Error('database not configured');
    const deps = createRoleExpiryReminderDeps(db, {} as Pick<Redis, 'publish'>);

    const grants = await deps.findExpiringGrants(NOW, 7);
    const playerIds = new Set(grants.map((grant) => grant.playerId));

    expect(playerIds.has(plainId)).toBe(true);
    expect(playerIds.has(subscriberId)).toBe(false);
  });
});

describeIfDb('expireSubscription against a real database', () => {
  const audit = {
    actor: { kind: 'system' as const, label: 'role-expirer' as const },
    actorIp: null,
    actionType: 'player.subscription.expire' as const,
    targetType: 'player' as const,
    targetId: subscriberId,
    before: { status: 'active' },
    after: { status: 'expired' },
    statusCode: 200 as const,
  };

  it('keeps the subscription active when its audit row cannot be written', async () => {
    if (!db) throw new Error('database not configured');

    // BigInt cannot be serialised into the jsonb context column, so the audit insert throws.
    await expect(
      expireSubscription(db, subscriptionId, NOW, { ...audit, context: { bad: 1n } }),
    ).rejects.toThrow();

    const [row] = await db
      .select({ status: vipSubscriptions.status })
      .from(vipSubscriptions)
      .where(eq(vipSubscriptions.id, subscriptionId));
    expect(row?.status).toBe('active');
  });

  it('expires the subscription and appends its audit row together', async () => {
    if (!db) throw new Error('database not configured');

    await expect(
      expireSubscription(db, subscriptionId, NOW, {
        ...audit,
        context: { subscription_id: subscriptionId },
      }),
    ).resolves.toBe(true);

    const [row] = await db
      .select({ status: vipSubscriptions.status })
      .from(vipSubscriptions)
      .where(eq(vipSubscriptions.id, subscriptionId));
    expect(row?.status).toBe('expired');
    const logged = await db.select().from(auditLog).where(eq(auditLog.targetId, subscriberId));
    expect(
      logged.filter((entry) => entry.actionType === 'player.subscription.expire'),
    ).toHaveLength(1);
  });
});
