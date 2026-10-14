import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { players } from './players.js';

/** IP ban rules: the "по IP" arm of the player-card ban subject picker. */
export const bannedIpRules = pgTable(
  'banned_ip_rules',
  {
    id: uuid('id').primaryKey().notNull().default(sql`gen_random_uuid()`),
    /** Bare IP or CIDR, exactly as entered (validated by the API layer). */
    pattern: text('pattern').notNull(),
    reason: text('reason'),
    isActive: boolean('is_active').notNull().default(true),
    createdBy: uuid('created_by').references(() => players.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    hitCount: integer('hit_count').notNull().default(0),
    lastHitAt: timestamp('last_hit_at', { withTimezone: true, mode: 'date' }),
  },
  (table) => [
    uniqueIndex('banned_ip_rules_pattern_key').on(table.pattern),
    index('banned_ip_rules_active_idx').on(table.isActive).where(sql`is_active`),
  ],
);

export type BannedIpRuleRow = typeof bannedIpRules.$inferSelect;
export type NewBannedIpRule = typeof bannedIpRules.$inferInsert;
