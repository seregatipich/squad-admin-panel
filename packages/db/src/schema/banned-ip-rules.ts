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

/**
 * IP ban rules (BANIP-1): the "по IP" arm of the player-card ban subject
 * picker. Squad's `AdminBan` only takes EOS/Steam identifiers, so an IP ban
 * is enforced by worker-log-ingest: a `player.connected` event whose IP
 * matches an active rule is kicked, mirroring `banned_name_rules`.
 *
 * `pattern` stores a bare address (`203.0.113.7`) or a CIDR (`203.0.113.0/24`);
 * the column is `text`, not `inet`, because Postgres `inet`/`cidr` normalize
 * input (`10.1.2.3/24` would silently become the network address) while the
 * panel must keep the operator's exact notation for display.
 */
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
  (table) => ({
    patternKey: uniqueIndex('banned_ip_rules_pattern_key').on(table.pattern),
    activeIdx: index('banned_ip_rules_active_idx').on(table.isActive).where(sql`is_active`),
  }),
);

export type BannedIpRuleRow = typeof bannedIpRules.$inferSelect;
export type NewBannedIpRule = typeof bannedIpRules.$inferInsert;
