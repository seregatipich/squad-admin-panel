import { sql } from 'drizzle-orm';
import { boolean, check, pgTable, smallint, timestamp, uuid } from 'drizzle-orm/pg-core';
import { players } from './players.js';

/**
 * Singleton settings row for outbound media publishing. Mirrors the `banlist_publication_settings`
 * / `clan_guard_settings` pattern.
 *
 * Retired (#206): the media publisher is removed and nothing reads or writes this table; it stays
 * only so a rollback finds it, until a later migration drops it.
 */
export const mediaPublishSettings = pgTable(
  'media_publish_settings',
  {
    id: smallint('id').primaryKey().default(1),
    releaseLocalFile: boolean('release_local_file').notNull().default(false),
    updatedByPlayerId: uuid('updated_by_player_id').references(() => players.id, {
      onDelete: 'set null',
    }),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [check('media_publish_settings_singleton', sql`${table.id} = 1`)],
);

export type MediaPublishSettingsRow = typeof mediaPublishSettings.$inferSelect;
export type NewMediaPublishSettings = typeof mediaPublishSettings.$inferInsert;
