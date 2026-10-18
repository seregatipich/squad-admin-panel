import { sql } from 'drizzle-orm';
import { check, index, numeric, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { mediaFiles } from './media-files.js';
import { players } from './players.js';

/** Longest note a timecode may carry, in characters. */
export const MEDIA_TIMECODE_NOTE_MAX_LENGTH = 200;

/**
 * Timecodes on a stored video (`media_files.kind = 'video'`): an offset into the
 * clip plus a short note, so a reviewer can jump straight to the moment that
 * matters. Ordered by `offset_seconds`; several timecodes may share one offset.
 *
 * `offset_seconds` holds at most one decimal (`numeric(8,1)`, read back as a
 * JS number). The database cannot know the clip's duration, so the upper bound
 * against it is the caller's (the web player) business; the column only refuses
 * negative offsets. `created_by_player_id` is null for timecodes an anonymous
 * uploader attached through a one-time upload link. Rows go with their media
 * file (`ON DELETE CASCADE`); a soft-deleted file keeps them, but every route
 * treats a soft-deleted file as missing.
 */
export const mediaTimecodes = pgTable(
  'media_timecodes',
  {
    id: uuid('id').primaryKey().notNull(),
    mediaFileId: uuid('media_file_id')
      .notNull()
      .references(() => mediaFiles.id, { onDelete: 'cascade' }),
    offsetSeconds: numeric('offset_seconds', { precision: 8, scale: 1, mode: 'number' }).notNull(),
    note: text('note').notNull(),
    createdByPlayerId: uuid('created_by_player_id').references(() => players.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    check('media_timecodes_offset_check', sql`${table.offsetSeconds} >= 0`),
    // 200 = MEDIA_TIMECODE_NOTE_MAX_LENGTH; a literal, because the CHECK is DDL, not a bound parameter.
    check('media_timecodes_note_check', sql`char_length(${table.note}) BETWEEN 1 AND 200`),
    index('media_timecodes_media_offset_idx').on(table.mediaFileId, table.offsetSeconds),
  ],
);

export type MediaTimecodeRow = typeof mediaTimecodes.$inferSelect;
export type NewMediaTimecode = typeof mediaTimecodes.$inferInsert;
