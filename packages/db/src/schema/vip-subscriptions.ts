import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { players } from './players.js';
import { vipTiers } from './vip-tiers.js';

/** Lifecycle of a recurring VIP subscription (VIPSUB-5). */
export const VIP_SUBSCRIPTION_STATUSES = ['active', 'cancelled', 'expired'] as const;
export type VipSubscriptionStatus = (typeof VIP_SUBSCRIPTION_STATUSES)[number];

/** Recurring VIP subscriptions. */
export const vipSubscriptions = pgTable(
  'vip_subscriptions',
  {
    id: uuid('id').primaryKey().notNull(),
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id, { onDelete: 'cascade' }),
    tierId: uuid('tier_id')
      .notNull()
      .references(() => vipTiers.id, { onDelete: 'restrict' }),
    status: text('status').notNull().default('active'),
    /** Period length in days; also the amount `role_expires_at` moves on renewal. */
    renewsEveryDays: integer('renews_every_days').notNull(),
    /** Price charged per period, snapshotted from the tier at creation time. */
    priceBonuses: integer('price_bonuses').notNull(),
    nextRenewalAt: timestamp('next_renewal_at', { withTimezone: true, mode: 'date' }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true, mode: 'date' }),
  },
  (table) => [
    index('vip_subscriptions_due_idx').on(table.status, table.nextRenewalAt),
    index('vip_subscriptions_player_idx').on(table.playerId),
    /** One live subscription per player — a duplicate purchase answers 409. */
    uniqueIndex('vip_subscriptions_one_active_idx')
      .on(table.playerId)
      .where(sql`status = 'active'`),
    check('vip_subscriptions_status_chk', sql`${table.status} IN ('active','cancelled','expired')`),
    check('vip_subscriptions_renews_every_days_chk', sql`${table.renewsEveryDays} > 0`),
    check('vip_subscriptions_price_bonuses_chk', sql`${table.priceBonuses} >= 0`),
  ],
);

export type VipSubscriptionRow = typeof vipSubscriptions.$inferSelect;
export type NewVipSubscription = typeof vipSubscriptions.$inferInsert;
