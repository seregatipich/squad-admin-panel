import type { Page } from '@/lib/data/dto';
import type { NoteView } from '@/lib/data/moderation';
import { isArrayOf, isFiniteNumber, isNullableString, isRecord } from '@/lib/json-guards';

/** How many notes the card reads; the backend pages by `next_cursor` and sends no total. */
export const NOTES_CARD_LIMIT = 100;

/** `POST /players/{id}/notes` `{body}` → `NoteView` (`moderation/routes.rs`). */
export const notesPostPath = (playerId: string) =>
  `/api/v1/players/${encodeURIComponent(playerId)}/notes`;

/** `GET /players/{id}/notes?limit` → `Page<NoteView>`, newest first. */
export const notesListPath = (playerId: string) =>
  `${notesPostPath(playerId)}?limit=${NOTES_CARD_LIMIT}`;

function isNoteView(value: unknown): value is NoteView {
  return (
    isRecord(value) &&
    isFiniteNumber(value.id) &&
    typeof value.body === 'string' &&
    (value.created_by_player_id === null || isFiniteNumber(value.created_by_player_id)) &&
    isNullableString(value.created_by_service_account_id) &&
    typeof value.created_at === 'string'
  );
}

/** Narrows a decoded `Page<NoteView>`; `null` on any shape mismatch. */
export function parseNotes(json: unknown): Page<NoteView> | null {
  if (
    !isRecord(json) ||
    !isArrayOf(json.items, isNoteView) ||
    !isNullableString(json.next_cursor)
  ) {
    return null;
  }
  return { items: json.items, next_cursor: json.next_cursor };
}
