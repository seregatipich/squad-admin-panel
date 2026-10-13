import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { roles } from './roles.js';

/**
 * VIP privilege tiers catalog (VIPSUB-3). A tier is a sellable package that maps to an existing
 * RBAC role.
 */
export const vipTiers = pgTable(
  'vip_tiers',
  {
    id: uuid('id').primaryKey().notNull(),
    name: text('name').notNull(),
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'restrict' }),
    description: text('description'),
    /** Default subscription length in days applied on grant; NULL means no default. */
    defaultDays: integer('default_days'),
    /** Bonus-point price in the internal privilege shop. NULL means the tier is not purchasable. */
    priceBonuses: integer('price_bonuses'),
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('vip_tiers_name_key').on(table.name),
    index('vip_tiers_role_id_idx').on(table.roleId),
    index('vip_tiers_purchasable_idx').on(table.isActive).where(sql`price_bonuses IS NOT NULL`),
    check('vip_tiers_default_days_positive', sql`default_days IS NULL OR default_days > 0`),
    check('vip_tiers_price_bonuses_nonneg_chk', sql`price_bonuses IS NULL OR price_bonuses >= 0`),
    check(
      'vip_tiers_price_requires_days_chk',
      sql`price_bonuses IS NULL OR default_days IS NOT NULL`,
    ),
  ],
);

export type VipTierRow = typeof vipTiers.$inferSelect;
export type NewVipTier = typeof vipTiers.$inferInsert;
