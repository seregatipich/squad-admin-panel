/**
 * Player marks as garnison-backend serves them (`features/moderation/types.rs`).
 *
 * `GET /players/{id}/marks[?all=true]` and `GET /mark-types` answer `{items: [...]}`.
 * Tone and icon of a type are local: see `components/mark-style.ts`.
 */

/** `MarkTypeView`. */
export interface MarkTypeView {
  /** `[a-z0-9_.-]{1,64}`, the key marks refer to. */
  code: string;
  title: string;
  /** New marks may use it. */
  active: boolean;
}

/** `MarkView`. */
export interface MarkView {
  id: number;
  player_id: number;
  /** `mark_types.code`. */
  mark_type: string;
  comment: string | null;
  created_by_player_id: number | null;
  created_by_service_account_id: string | null;
  created_at: string;
  /** `null` while the mark is active. */
  removed_at: string | null;
  removed_by_player_id: number | null;
  removed_by_service_account_id: string | null;
  remove_reason: string | null;
}

/** `{items}` envelope of the marks and mark-types lists. */
export interface MarkItems<T> {
  items: T[];
}

/** `GET /players/{id}/marks?all=true`: active and removed marks. */
export function playerMarksPath(playerId: string | number): string {
  return `/api/v1/players/${playerId}/marks?all=true`;
}

/** Cache prefix of one player's marks, dropped around every mark mutation. */
export function playerMarksPrefix(playerId: string | number): string {
  return `/api/v1/players/${playerId}/marks`;
}

export const MARK_TYPES_PATH = '/api/v1/mark-types';

export function isActiveMark(mark: MarkView): boolean {
  return mark.removed_at === null;
}

/** Items of a `{items}` body; anything else (old shape, error page) reads as empty. */
export function itemsOf<T>(body: MarkItems<T> | null | undefined): T[] {
  return Array.isArray(body?.items) ? body.items : [];
}

/** `code → title` of the known types. */
export function markTitles(types: readonly MarkTypeView[]): ReadonlyMap<string, string> {
  return new Map(types.map((type) => [type.code, type.title]));
}

/** Title of a mark type; the raw code when the type is unknown to this client. */
export function markTitle(titles: ReadonlyMap<string, string>, code: string): string {
  return titles.get(code) ?? code;
}
