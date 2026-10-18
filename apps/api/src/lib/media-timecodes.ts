import type { DatabaseClient } from '@squad/db';
import { type MediaTimecodeRow, mediaTimecodes } from '@squad/db/schema';
import type { MediaTimecodeResponse } from '@squad/shared-types';
import { asc, inArray } from 'drizzle-orm';

/**
 * Who is asking, for the per-row `can_edit` flag: a timecode is editable by
 * its author and by a `can_manage_media` holder. `null` (no panel identity)
 * edits nothing.
 */
export interface TimecodeViewer {
  playerId: string;
  canManageMedia: boolean;
}

/** True when `viewer` may change or delete `row` (author or `can_manage_media`). */
export function canEditTimecode(
  row: Pick<MediaTimecodeRow, 'createdByPlayerId'>,
  viewer: TimecodeViewer | null,
): boolean {
  if (!viewer) return false;
  return viewer.canManageMedia || row.createdByPlayerId === viewer.playerId;
}

/** Serializes one `media_timecodes` row for `viewer`; see {@link MediaTimecodeResponse}. */
export function serializeMediaTimecode(
  row: MediaTimecodeRow,
  viewer: TimecodeViewer | null,
): MediaTimecodeResponse {
  return {
    id: row.id,
    media_file_id: row.mediaFileId,
    offset_seconds: Number(row.offsetSeconds),
    note: row.note,
    created_by_player_id: row.createdByPlayerId,
    created_at: row.createdAt.toISOString(),
    can_edit: canEditTimecode(row, viewer),
  };
}

/**
 * Loads the timecodes of several media files in one query, grouped by media
 * id and ordered by offset (ties by creation, then id), so a listing can embed
 * them instead of the UI fetching each video's timecodes separately.
 *
 * @param db - Database client.
 * @param mediaIds - Media file ids; an empty list issues no query.
 * @param viewer - Caller the `can_edit` flags are computed for.
 * @returns Map from media id to its ordered timecodes; ids without any are absent.
 */
export async function loadTimecodesByMedia(
  db: DatabaseClient,
  mediaIds: readonly string[],
  viewer: TimecodeViewer | null,
): Promise<Map<string, MediaTimecodeResponse[]>> {
  const byMedia = new Map<string, MediaTimecodeResponse[]>();
  if (mediaIds.length === 0) return byMedia;
  const rows = await db
    .select()
    .from(mediaTimecodes)
    .where(inArray(mediaTimecodes.mediaFileId, [...mediaIds]))
    .orderBy(
      asc(mediaTimecodes.mediaFileId),
      asc(mediaTimecodes.offsetSeconds),
      asc(mediaTimecodes.createdAt),
      asc(mediaTimecodes.id),
    );
  for (const row of rows) {
    const list = byMedia.get(row.mediaFileId) ?? [];
    list.push(serializeMediaTimecode(row, viewer));
    byMedia.set(row.mediaFileId, list);
  }
  return byMedia;
}
