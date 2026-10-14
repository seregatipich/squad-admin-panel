import { pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { players } from './players.js';

/** Discord identity bound to a panel player by the OAuth2 `identify` flow. */
export const playerDiscordLinks = pgTable('player_discord_links', {
  playerId: uuid('player_id')
    .primaryKey()
    .notNull()
    .references(() => players.id, { onDelete: 'cascade' }),
  discordUserId: text('discord_user_id').notNull().unique(),
  discordUsername: text('discord_username').notNull(),
  linkedAt: timestamp('linked_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
});

export type PlayerDiscordLinkRow = typeof playerDiscordLinks.$inferSelect;
export type NewPlayerDiscordLink = typeof playerDiscordLinks.$inferInsert;
