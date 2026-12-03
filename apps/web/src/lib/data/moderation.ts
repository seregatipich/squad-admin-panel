/**
 * Player-scoped moderation records: notes, marks and the moderation-action
 * journal (`features/moderation`). Bans, kicks and warns live with the
 * moderation workstream; here only what the player profile reads and edits.
 */
import type { PlayerId } from '@/lib/ids';
import type { IsoDateTime, Page, Uuid } from './dto';
import { type CallOptions, getJson, getStream, sendEmpty, sendJson } from './transport';

/** `NoteView` — `moderation/types.rs`. Who wrote it: a player or a service account. */
export interface NoteView {
  id: number;
  player_id: PlayerId;
  body: string;
  created_by_player_id: PlayerId | null;
  created_by_service_account_id: Uuid | null;
  created_at: IsoDateTime;
  updated_at: IsoDateTime;
}

/** `MarkView`; a removed mark keeps `removed_*` and the reason. */
export interface MarkView {
  id: number;
  player_id: PlayerId;
  mark_type: string;
  comment: string | null;
  created_by_player_id: PlayerId | null;
  created_by_service_account_id: Uuid | null;
  created_at: IsoDateTime;
  removed_at: IsoDateTime | null;
  removed_by_player_id: PlayerId | null;
  removed_by_service_account_id: Uuid | null;
  remove_reason: string | null;
}

/** `ActionView` — one row of the moderation journal (`kind`: `ban`, `unban`, …). */
export interface ActionView {
  id: number;
  kind: string;
  server_id: Uuid | null;
  target_player_id: PlayerId | null;
  ban_id: number | null;
  rule_code: string | null;
  text: string | null;
  via_api_key: boolean;
  created_by_player_id: PlayerId | null;
  created_by_service_account_id: Uuid | null;
  /** `ok`, `failed` or `timeout`. */
  result: string;
  reverted_at: IsoDateTime | null;
  reverted_by_player_id: PlayerId | null;
  reverted_by_service_account_id: Uuid | null;
  revert_reason: string | null;
  created_at: IsoDateTime;
}

const playerPath = (player: PlayerId | string, tail: string) =>
  `/players/${encodeURIComponent(String(player))}/${tail}` as const;

export interface PageQuery {
  readonly cursor?: string | null;
  readonly limit?: number;
}

// --- bulk

/** `BulkAction` — `moderation/types.rs:249`. */
export type BulkAction = 'kick' | 'warn' | 'player_message' | 'ban';

/** `BulkItemResult` — one per request item, in request order. */
export interface BulkItemResult {
  index: number;
  ok: boolean;
  status: number;
  code: string | null;
  message: string | null;
  action_id: number | null;
  ban_id: number | null;
}

/** `BulkResponse` — answer of `POST /moderation/bulk`. */
export interface BulkResponse {
  succeeded: number;
  failed: number;
  items: BulkItemResult[];
}

export interface BulkTarget {
  /** Server; a ban without one is global. */
  readonly serverId: Uuid | null;
  /** `players.id`, SteamID64 or EOS ID. */
  readonly player: string;
}

/**
 * `POST /moderation/bulk` (`BulkRequest`, `deny_unknown_fields`): one action over 1–50 targets.
 * `text` is the reason (kick, ban) or the message (warn, message); `durationMinutes` `null` —
 * a permanent ban.
 */
export function bulkModerate(request: {
  readonly action: BulkAction;
  readonly text: string;
  readonly targets: readonly BulkTarget[];
  readonly durationMinutes?: number | null;
  readonly ruleCode?: string | null;
}): Promise<BulkResponse> {
  return sendJson<BulkResponse>('POST', '/moderation/bulk', {
    confirm_bulk: true,
    action: request.action,
    text: request.text,
    ...(request.ruleCode ? { rule_code: request.ruleCode } : {}),
    ...(request.action === 'ban' && request.durationMinutes != null
      ? { duration_minutes: request.durationMinutes }
      : {}),
    items: request.targets.map((target) => ({
      ...(target.serverId ? { server_id: target.serverId } : {}),
      player: target.player,
    })),
  });
}

// --- notes

export function listNotes(
  player: PlayerId | string,
  query: PageQuery = {},
  options?: CallOptions,
): Promise<Page<NoteView>> {
  return getJson<Page<NoteView>>(
    playerPath(player, 'notes'),
    { cursor: query.cursor, limit: query.limit },
    options,
  );
}

/**
 * `GET /notes` — notes of every player, newest first; `playerId` narrows to one `players.id`.
 * The backend takes nothing else (no text search, author, dates or deleted notes).
 */
export async function listAllNotes(
  query: PageQuery & { readonly playerId?: PlayerId | string } = {},
  options?: CallOptions,
): Promise<Page<NoteView>> {
  const body = await getJson<Page<NoteView> | NoteView[]>(
    '/notes',
    { cursor: query.cursor, limit: query.limit, player_id: query.playerId },
    options,
  );
  // The phase-0 inventory lists a bare array; the handler in `moderation/service/notes.rs` pages.
  return Array.isArray(body) ? { items: body, next_cursor: null } : body;
}

/** `GET /notes/export` — `notes.csv`, every note; the backend has no filter or cap. */
export async function exportNotes(options?: CallOptions): Promise<Blob> {
  const response = await getStream('/notes/export', 'text/csv', undefined, options);
  return new Blob([await response.arrayBuffer()], { type: 'text/csv' });
}

export function createNote(player: PlayerId | string, body: string): Promise<NoteView> {
  return sendJson<NoteView>('POST', playerPath(player, 'notes'), { body });
}

/** `PATCH /notes/{id}` — only the author may edit. */
export function updateNote(noteId: number, body: string): Promise<NoteView> {
  return sendJson<NoteView>('PATCH', `/notes/${noteId}`, { body });
}

/** `DELETE /notes/{id}` — `204`, only the author. */
export function deleteNote(noteId: number): Promise<void> {
  return sendEmpty('DELETE', `/notes/${noteId}`);
}

// --- marks

/** `GET /players/{id}/marks` — active marks, or with `all` the removed ones too. Not paged. */
export async function listMarks(
  player: PlayerId | string,
  { all = false }: { all?: boolean } = {},
  options?: CallOptions,
): Promise<readonly MarkView[]> {
  const result = await getJson<{ items: MarkView[] }>(
    playerPath(player, 'marks'),
    { all: all ? true : undefined },
    options,
  );
  return result.items;
}

export function createMark(
  player: PlayerId | string,
  mark: { markType: string; comment?: string },
): Promise<MarkView> {
  return sendJson<MarkView>('POST', playerPath(player, 'marks'), {
    mark_type: mark.markType,
    comment: mark.comment?.trim() || undefined,
  });
}

/** `DELETE /players/{id}/marks/{markId}` with a required reason; answers the removed mark. */
export function removeMark(
  player: PlayerId | string,
  markId: number,
  reason: string,
): Promise<MarkView> {
  return sendJson<MarkView>('DELETE', playerPath(player, `marks/${markId}`), { reason });
}

// --- moderation journal

export function listModerationActions(
  player: PlayerId | string,
  query: PageQuery = {},
  options?: CallOptions,
): Promise<Page<ActionView>> {
  return getJson<Page<ActionView>>(
    playerPath(player, 'moderation-actions'),
    { cursor: query.cursor, limit: query.limit },
    options,
  );
}

export function revertModerationAction(actionId: number, reason: string): Promise<ActionView> {
  return sendJson<ActionView>('POST', `/moderation-actions/${actionId}/revert`, { reason });
}
