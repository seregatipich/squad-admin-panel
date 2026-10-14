import { randomUUID } from 'node:crypto';
import {
  adminsCfgSyncOutbox,
  bonusTransactions,
  createDatabaseClient,
  players,
  roles,
  vipSubscriptions,
  vipTiers,
} from '@squad/db';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type Redis from 'ioredis';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import {
  createSubscriptionRenewalDeps,
  runSubscriptionRenewalTick,
} from '../../src/role-expirer/renewal.js';

const DATABASE_URL = process.env.DATABASE_URL;

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const TIER_PRICE = 100;
const TIER_DAYS = 30;

/** Reserved test SteamID next to the block the other renewal suites use. */
const STEAM = 76561197999985810n;

const db = DATABASE_URL ? createDatabaseClient(DATABASE_URL) : null;

const playerId = randomUUID();
const roleId = randomUUID();
const tierId = randomUUID();
const subscriptionId = randomUUID();
const passStart = new Date();
/** Overdue by 3.2 periods, i.e. an outage that spanned three missed renewals. */
const dueAt = new Date(passStart.getTime() - 3.2 * TIER_DAYS * DAY_MS);

/** Consecutive hourly renewal passes the scenario runs. */
const PASS_HOURS = [0, 1, 2];
const passTime = (hour: number) => new Date(passStart.getTime() + hour * HOUR_MS);
const passRequestId = (hour: number) => `role-expirer:renewals:${passTime(hour).toISOString()}`;

const redis = { publish: vi.fn(async () => 1) } as unknown as Pick<Redis, 'publish'>;
const diag = { emit: vi.fn(async () => undefined) };

beforeAll(async () => {
  if (!db) return;
  await db.delete(players).where(eq(players.steamId64, STEAM));
  await db.insert(roles).values({ id: roleId, name: `CatchUpVip-${roleId}` });
  await db.insert(vipTiers).values({
    id: tierId,
    name: `Catch-up Tier ${tierId}`,
    roleId,
    defaultDays: TIER_DAYS,
    priceBonuses: TIER_PRICE,
  });
  await db.insert(players).values({
    id: playerId,
    steamId64: STEAM,
    canonicalName: 'RenewalCatchUp',
    canonicalNameNormalized: 'renewalcatchup',
    bonusBalance: 1000,
    roleId,
    roleExpiresAt: new Date(passStart.getTime() - 40 * DAY_MS),
  });
  await db.insert(vipSubscriptions).values({
    id: subscriptionId,
    playerId,
    tierId,
    status: 'active',
    renewsEveryDays: TIER_DAYS,
    priceBonuses: TIER_PRICE,
    nextRenewalAt: dueAt,
  });
});

afterAll(async () => {
  if (!db) return;
  await db.delete(vipSubscriptions).where(eq(vipSubscriptions.tierId, tierId));
  await db.delete(bonusTransactions).where(eq(bonusTransactions.playerId, playerId));
  await db.delete(players).where(eq(players.steamId64, STEAM));
  await db.delete(vipTiers).where(eq(vipTiers.id, tierId));
  await db.delete(roles).where(eq(roles.id, roleId));
  await db.delete(adminsCfgSyncOutbox).where(
    inArray(
      sql`${adminsCfgSyncOutbox.payload}->>'request_id'`,
      PASS_HOURS.map((hour) => passRequestId(hour)),
    ),
  );
  await db.$client.end();
});

describeIfDb('renewal catch-up after an outage (real database)', () => {
  it('charges a subscription overdue by several periods once, across consecutive hourly passes', async () => {
    if (!db) return;
    const deps = createSubscriptionRenewalDeps(db, redis);

    for (const hour of PASS_HOURS) {
      await runSubscriptionRenewalTick({ ...deps, now: passTime(hour), diag });
    }

    const spends = await db
      .select({ amount: bonusTransactions.amount })
      .from(bonusTransactions)
      .where(and(eq(bonusTransactions.playerId, playerId), eq(bonusTransactions.type, 'spend')));
    expect(spends).toEqual([{ amount: -TIER_PRICE }]);

    const [subscription] = await db
      .select({ status: vipSubscriptions.status, nextRenewalAt: vipSubscriptions.nextRenewalAt })
      .from(vipSubscriptions)
      .where(eq(vipSubscriptions.id, subscriptionId));
    expect(subscription?.status).toBe('active');
    // 3.2 periods overdue: the grid dates are dueAt + 1..3 periods (all past), so the
    // next one is dueAt + 4 periods, less than one period away.
    expect(subscription?.nextRenewalAt.getTime()).toBe(dueAt.getTime() + 4 * TIER_DAYS * DAY_MS);
    expect(subscription?.nextRenewalAt.getTime()).toBeGreaterThan(passStart.getTime());
    expect(subscription?.nextRenewalAt.getTime()).toBeLessThanOrEqual(
      passStart.getTime() + TIER_DAYS * DAY_MS,
    );
  });
});
