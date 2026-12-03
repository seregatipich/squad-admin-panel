/**
 * Whitelist: requests (`GET /whitelist`, approve, reject), members (`GET/POST /whitelist/members`,
 * `DELETE /whitelist/members/{id}`) and the player's own application (`POST /whitelist`). DTOs are
 * hand-written from `crates/panel/src/features/moderation/types.rs:1337-1470` (garnison-backend).
 * Staff routes need `whitelist:manage`; applying needs only a Steam session.
 */
import type { Page } from './dto';
import { type CallOptions, getJson, sendJson } from './transport';

/** Largest `limit` of the whitelist lists (`moderation/service/whitelist.rs:34`). */
export const WHITELIST_MAX_LIMIT = 200;
/** `moderation/service/whitelist.rs:30-32`. */
export const WHITELIST_MESSAGE_MAX = 500;
export const WHITELIST_COMMENT_MAX = 500;

/** `WhitelistState` — `moderation/types.rs:1310`. */
export type WhitelistState = 'pending' | 'approved' | 'rejected';
export const WHITELIST_STATES: readonly WhitelistState[] = ['pending', 'approved', 'rejected'];

/** `WhitelistRequestView` — `moderation/types.rs:1387`. */
export interface WhitelistRequestView {
  id: number;
  player_id: number;
  steam_id: string | null;
  player_name: string | null;
  /** `null` for a global request. */
  server_id: string | null;
  message: string | null;
  state: WhitelistState;
  decided_by_player_id: number | null;
  decided_by_service_account_id: string | null;
  decided_at: string | null;
  decision_comment: string | null;
  /** The role assignment the approval made (`null` once removed). */
  role_assignment_id: number | null;
  created_at: string;
}

/** `WhitelistMemberView` — `moderation/types.rs:1450`. */
export interface WhitelistMemberView {
  /** Key of `DELETE /whitelist/members/{id}`. */
  assignment_id: number;
  player_id: number;
  steam_id: string | null;
  eos_id: string | null;
  player_name: string | null;
  /** `null` for a global membership. */
  server_id: string | null;
  expires_at: string | null;
  comment: string | null;
  granted_by_player_id: number | null;
  granted_by_service_account_id: string | null;
  created_at: string;
}

/** Body of `POST /whitelist/members` — `AddWhitelistMember` (`deny_unknown_fields`). */
export interface AddWhitelistMemberRequest {
  /** `player_id`, SteamID64 or EOS ID. */
  player: string;
  server_id?: string | null;
  expires_at?: string | null;
  comment?: string | null;
}

/** Machine codes of the whitelist routes (`moderation/service/whitelist.rs`), as banner text. */
export const WHITELIST_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  whitelist_role_unavailable:
    'Роль whitelist (WHITELIST_ROLE на бэкенде) не найдена или это роль персонала — выдача невозможна.',
  own_role: 'Свой whitelist менять нельзя.',
  unknown_server: 'Сервер не найден.',
  invalid_expiry: 'Срок окончания должен быть в будущем.',
  steam_session_required: 'Заявку можно подать только после входа через Steam.',
  already_whitelisted: 'Игрок уже в whitelist.',
  request_pending: 'Заявка уже ждёт решения.',
  already_decided: 'По заявке уже приняли решение — обновите список.',
  invalid_player_id: 'Не удалось распознать игрока: нужен SteamID64, EOS ID или номер игрока.',
  not_found: 'Не найдено — запись могли удалить.',
};

/** One page of `GET /whitelist`, newest first. */
export function listWhitelistRequests(
  query: { state?: WhitelistState; serverId?: string; cursor?: string | null; limit?: number } = {},
  options?: CallOptions,
): Promise<Page<WhitelistRequestView>> {
  return getJson<Page<WhitelistRequestView>>(
    '/whitelist',
    { cursor: query.cursor, limit: query.limit, state: query.state, server_id: query.serverId },
    options,
  );
}

/** `POST /whitelist/{id}/approve` — grants the whitelist role; permanent without `expires_at`. */
export function approveWhitelistRequest(
  id: number,
  body: { comment?: string | null; expires_at?: string | null },
): Promise<WhitelistRequestView> {
  return sendJson<WhitelistRequestView>('POST', `/whitelist/${id}/approve`, body);
}

/** `POST /whitelist/{id}/reject`. */
export function rejectWhitelistRequest(
  id: number,
  body: { comment?: string | null },
): Promise<WhitelistRequestView> {
  return sendJson<WhitelistRequestView>('POST', `/whitelist/${id}/reject`, body);
}

/** One page of `GET /whitelist/members` (active holders of the whitelist role). */
export function listWhitelistMembers(
  query: { serverId?: string; cursor?: string | null; limit?: number } = {},
  options?: CallOptions,
): Promise<Page<WhitelistMemberView>> {
  return getJson<Page<WhitelistMemberView>>(
    '/whitelist/members',
    { cursor: query.cursor, limit: query.limit, server_id: query.serverId },
    options,
  );
}

/** `POST /whitelist/members` (`201`). */
export function addWhitelistMember(body: AddWhitelistMemberRequest): Promise<WhitelistMemberView> {
  return sendJson<WhitelistMemberView>('POST', '/whitelist/members', body);
}

/** `DELETE /whitelist/members/{assignmentId}`; returns the removed membership. */
export function removeWhitelistMember(assignmentId: number): Promise<WhitelistMemberView> {
  return sendJson<WhitelistMemberView>('DELETE', `/whitelist/members/${assignmentId}`);
}

/** `POST /whitelist` — the session's player applies (global without `server_id`; 5 per hour). */
export function applyForWhitelist(body: {
  server_id?: string | null;
  message?: string | null;
}): Promise<WhitelistRequestView> {
  return sendJson<WhitelistRequestView>('POST', '/whitelist', body);
}
