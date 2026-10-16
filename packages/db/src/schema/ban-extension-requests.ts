import { sql } from 'drizzle-orm';
import {
  bigserial,
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { moderationActions } from './moderation-actions.js';
import { players } from './players.js';
import { servers } from './servers.js';

/**
 * Ban-extension request queue. A moderator with `mod:ban_temp` but without
 * `mod:ban_perm` who hit the permanent-ban ceiling files a request here;
 * someone holding `mod:ban_extend` approves or rejects it in the panel queue.
 * Approving issues a fresh `AdminBan` with the requested length — Squad's
 * `Bans.cfg` is append-only, so the later line effectively extends the ban.
 *
 * One open request per moderation action: a second request on the same ban
 * must wait for the first to be decided (partial unique index on
 * `moderation_action_id WHERE status = 'pending'`).
 *
 * {@link banLength} mirrors `moderation_actions.context.ban_length`: the RCON
 * duration string sent to `AdminBan`, where `'0'` is permanent.
 * {@link appliedActionId} records the ledger row of the extension ban an
 * approval actually enforced, so the audit trail links request -> new ban.
 */
export const banExtensionRequests = pgTable(
  'ban_extension_requests',
  {
    id: uuid('id').primaryKey().notNull().default(sql`gen_random_uuid()`),
    number: bigserial('number', { mode: 'number' }).notNull(),
    moderationActionId: uuid('moderation_action_id')
      .notNull()
      .references(() => moderationActions.id, { onDelete: 'cascade' }),
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id, { onDelete: 'cascade' }),
    serverId: uuid('server_id')
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    requestedBy: uuid('requested_by')
      .notNull()
      .references(() => players.id, { onDelete: 'cascade' }),
    banLength: text('ban_length').notNull(),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('pending'),
    decidedBy: uuid('decided_by').references(() => players.id, { onDelete: 'set null' }),
    decisionNote: text('decision_note'),
    appliedActionId: uuid('applied_action_id').references(() => moderationActions.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true, mode: 'date' }),
  },
  (table) => ({
    numberKey: uniqueIndex('ban_extension_requests_number_key').on(table.number),
    statusCreatedIdx: index('ban_extension_requests_status_created_idx').on(
      table.status,
      table.createdAt,
    ),
    playerIdx: index('ban_extension_requests_player_idx').on(table.playerId),
    actionIdx: index('ban_extension_requests_action_idx').on(table.moderationActionId),
    openActionUnique: uniqueIndex('ban_extension_requests_open_action_unique_idx')
      .on(table.moderationActionId)
      .where(sql`status = 'pending'`),
    statusCheck: check(
      'ban_extension_requests_status_enum',
      // 'applying' is the transient claim between pending and decided: an
      // approve takes it before enforcing the AdminBan so a second decider
      // loses the CAS and never applies a duplicate ban.
      sql`status IN ('pending','applying','approved','rejected')`,
    ),
    banLengthCheck: check(
      'ban_extension_requests_ban_length_len',
      sql`char_length(ban_length) BETWEEN 1 AND 64`,
    ),
    reasonLenCheck: check(
      'ban_extension_requests_reason_len',
      sql`char_length(reason) BETWEEN 1 AND 1000`,
    ),
    decisionNoteLenCheck: check(
      'ban_extension_requests_decision_note_len',
      sql`decision_note IS NULL OR char_length(decision_note) <= 2000`,
    ),
  }),
);

export type BanExtensionRequestRow = typeof banExtensionRequests.$inferSelect;
export type NewBanExtensionRequest = typeof banExtensionRequests.$inferInsert;
