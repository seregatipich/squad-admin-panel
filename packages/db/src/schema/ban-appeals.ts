import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  check,
  index,
  inet,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { moderationActions } from './moderation-actions.js';
import { players } from './players.js';

/**
 * Ban-appeal portal queue. Resolution is best-effort at submit time, and approving an appeal
 * without a resolved player simply has no bans to revert.
 *
 * Retained for rollback compatibility only: the ban-appeal portal was removed from the panel, so
 * the only remaining writer is the `worker-event-partition` retention sweep that clears old
 * submitter IPs. A later migration drops the table once no release that still uses it can be
 * rolled back to.
 */
export const banAppeals = pgTable(
  'ban_appeals',
  {
    id: uuid('id').primaryKey().notNull().default(sql`gen_random_uuid()`),
    number: bigserial('number', { mode: 'number' }).notNull(),
    playerId: uuid('player_id').references(() => players.id, { onDelete: 'cascade' }),
    moderationActionId: uuid('moderation_action_id').references(() => moderationActions.id, {
      onDelete: 'set null',
    }),
    steamId64: bigint('steam_id64', { mode: 'bigint' }).notNull(),
    body: text('body').notNull(),
    contact: text('contact'),
    status: text('status').notNull().default('pending'),
    handlerPlayerId: uuid('handler_player_id').references(() => players.id, {
      onDelete: 'set null',
    }),
    decisionNote: text('decision_note'),
    internalNote: text('internal_note'),
    trackingToken: text('tracking_token'),
    trackingTokenHash: text('tracking_token_hash').notNull(),
    submitterIp: inet('submitter_ip'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true, mode: 'date' }),
  },
  (table) => [
    uniqueIndex('ban_appeals_number_key').on(table.number),
    uniqueIndex('ban_appeals_tracking_token_key').on(table.trackingToken),
    uniqueIndex('ban_appeals_tracking_token_hash_key').on(table.trackingTokenHash),
    index('ban_appeals_status_created_idx').on(table.status, table.createdAt),
    index('ban_appeals_player_idx').on(table.playerId),
    index('ban_appeals_action_idx').on(table.moderationActionId),
    uniqueIndex('ban_appeals_open_steam_unique_idx')
      .on(table.steamId64)
      .where(sql`status IN ('pending','in_review')`),
    check('ban_appeals_status_enum', sql`status IN ('pending','in_review','approved','rejected')`),
    check('ban_appeals_body_len', sql`char_length(body) <= 4000`),
    check('ban_appeals_contact_len', sql`contact IS NULL OR char_length(contact) <= 200`),
    check(
      'ban_appeals_decision_note_len',
      sql`decision_note IS NULL OR char_length(decision_note) <= 2000`,
    ),
    check(
      'ban_appeals_internal_note_len',
      sql`internal_note IS NULL OR char_length(internal_note) <= 2000`,
    ),
  ],
);

export type BanAppealRow = typeof banAppeals.$inferSelect;
export type NewBanAppeal = typeof banAppeals.$inferInsert;
