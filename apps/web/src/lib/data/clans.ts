/**
 * Clans: `GET/POST /clans`, `GET/PATCH/DELETE /clans/{id}` and the member routes. DTOs are
 * hand-written from `crates/panel/src/features/clans/types.rs` (garnison-backend), routes in
 * `clans/routes.rs:27`. Reads need `clans:read`, every change `clans:manage`. Only `panel` clans
 * change name, tag or members; `rnsquadjs` clans follow RNSquadJS snapshots and take only a priority.
 */
import type { Page } from './dto';
import { type CallOptions, getJson, sendEmpty, sendJson } from './transport';

/** Largest `limit` of the clan routes (`clans/service.rs:25`). */
export const CLANS_MAX_LIMIT = 200;
/** Players per add/remove request (`clans/service.rs:28`). */
export const CLAN_MEMBERS_PER_REQUEST = 100;
/** `clans/service.rs:31-32`. */
export const CLAN_TAG_MAX = 32;
export const CLAN_NAME_MAX = 128;

/** `panel`: created in the panel; `rnsquadjs`: managed by RNSquadJS `clan_tags` snapshots. */
export type ClanSource = 'panel' | 'rnsquadjs';

/** `ClanDto` — `clans/types.rs:20`. */
export interface ClanDto {
  id: number;
  tag: string;
  name: string;
  /** A newer backend may add sources; they read as plain strings. */
  source: ClanSource | (string & {});
  /** Until when the members get a reserve slot; `null`: no priority. */
  priority_expires_at: string | null;
  member_count: number;
  created_at: string;
  updated_at: string;
}

/** `MemberDto` — `clans/types.rs:40`. */
export interface ClanMemberDto {
  player_id: number;
  /** Last known nickname (`[erased]` for erased players). */
  name: string | null;
  steam_id: string | null;
  eos_id: string | null;
  joined_at: string;
}

/** Body of `POST /clans` — `NewClan` (`deny_unknown_fields`). */
export interface NewClanRequest {
  tag: string;
  name: string;
  priority_expires_at?: string | null;
}

/** Body of `PATCH /clans/{id}` — `ClanPatch`: absent keeps, `priority_expires_at: null` ends the priority. */
export interface ClanPatchRequest {
  tag?: string;
  name?: string;
  priority_expires_at?: string | null;
}

/** Machine codes of the clan routes (`clans/service.rs`), as banner text. */
export const CLAN_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  tag_taken: 'Клан с таким тегом уже есть.',
  managed_by_rnsquadjs: 'Этот клан ведёт RNSquadJS — состав, тег и название меняются только там.',
  invalid_player_id: 'Не удалось распознать игрока: нужен SteamID64, EOS ID или номер игрока.',
  not_found: 'Не найдено — клан или игрок могли удалить.',
};

export const isPanelClan = (clan: Pick<ClanDto, 'source'>): boolean => clan.source === 'panel';

/** One page of `GET /clans`, by id. */
export function listClans(
  query: { source?: ClanSource; cursor?: string | null; limit?: number } = {},
  options?: CallOptions,
): Promise<Page<ClanDto>> {
  return getJson<Page<ClanDto>>(
    '/clans',
    { source: query.source, cursor: query.cursor, limit: query.limit },
    options,
  );
}

/** `GET /clans/{id}`. */
export function getClan(id: number, options?: CallOptions): Promise<ClanDto> {
  return getJson<ClanDto>(`/clans/${id}`, undefined, options);
}

/** `POST /clans` — a `panel` clan (`201`; `409 tag_taken`). */
export function createClan(body: NewClanRequest): Promise<ClanDto> {
  return sendJson<ClanDto>('POST', '/clans', body);
}

/** `PATCH /clans/{id}` (`409 tag_taken | managed_by_rnsquadjs`). */
export function updateClan(id: number, body: ClanPatchRequest): Promise<ClanDto> {
  return sendJson<ClanDto>('PATCH', `/clans/${id}`, body);
}

/** `DELETE /clans/{id}` — a `panel` clan with its members (`204`). */
export function deleteClan(id: number): Promise<void> {
  return sendEmpty('DELETE', `/clans/${id}`);
}

/** One page of `GET /clans/{id}/members`, by `player_id`. */
export function listClanMembers(
  id: number,
  query: { cursor?: string | null; limit?: number } = {},
  options?: CallOptions,
): Promise<Page<ClanMemberDto>> {
  return getJson<Page<ClanMemberDto>>(
    `/clans/${id}/members`,
    { cursor: query.cursor, limit: query.limit },
    options,
  );
}

/** `POST /clans/{id}/members` — players by `player_id`, SteamID64 or EOS ID; returns the clan. */
export function addClanMembers(id: number, players: string[]): Promise<ClanDto> {
  return sendJson<ClanDto>('POST', `/clans/${id}/members`, { players });
}

/** `DELETE /clans/{id}/members/{playerId}`; returns the clan. */
export function removeClanMember(id: number, playerId: number): Promise<ClanDto> {
  return sendJson<ClanDto>('DELETE', `/clans/${id}/members/${playerId}`);
}

/** Splits pasted ids (lines, commas, spaces) into distinct non-empty entries. */
export function parsePlayerList(text: string): string[] {
  return [...new Set(text.split(/[\s,;]+/).filter((entry) => entry !== ''))];
}
