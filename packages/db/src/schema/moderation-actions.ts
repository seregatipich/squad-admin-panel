import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { playerReports } from './player-reports.js';
import { players } from './players.js';
import { servers } from './servers.js';

/** Per-player moderation ledger. */
export const moderationActions = pgTable(
  'moderation_actions',
  {
    id: uuid('id').primaryKey().notNull().default(sql`gen_random_uuid()`),
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id, { onDelete: 'cascade' }),
    serverId: uuid('server_id').references(() => servers.id, { onDelete: 'set null' }),
    actionType: text('action_type').notNull(),
    authorPlayerId: uuid('author_player_id').references(() => players.id, { onDelete: 'set null' }),
    authorSystemLabel: text('author_system_label'),
    reason: text('reason'),
    context: jsonb('context').notNull().default({}),
    reportId: uuid('report_id').references(() => playerReports.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    revertedAt: timestamp('reverted_at', { withTimezone: true, mode: 'date' }),
    revertedBy: uuid('reverted_by').references(() => players.id, { onDelete: 'set null' }),
  },
  (table) => [
    index('moderation_actions_player_created_idx').on(table.playerId, table.createdAt),
    index('moderation_actions_action_type_idx').on(table.actionType, table.createdAt),
    index('moderation_actions_server_created_idx').on(table.serverId, table.createdAt),
    index('moderation_actions_report_idx').on(table.reportId),
    check(
      'moderation_actions_author_present',
      sql`author_player_id IS NOT NULL OR author_system_label IS NOT NULL`,
    ),
  ],
);

export type ModerationActionRow = typeof moderationActions.$inferSelect;
export type NewModerationAction = typeof moderationActions.$inferInsert;
