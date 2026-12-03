/**
 * Identifiers of garnison-backend: players are `i64` (`players.id`), servers,
 * sessions and service accounts are UUIDs, `SteamID64` and EOS ID are strings.
 */
export { isUuid } from './uuid';

/** `players.id`. The backend's `i64` stays below 2^53 in practice; larger values are rejected. */
export type PlayerId = number;

const PLAYER_ID_PATTERN = /^[1-9]\d{0,15}$/;
const STEAM_ID_PATTERN = /^7656\d{13}$/;
const EOS_ID_PATTERN = /^[0-9a-f]{32}$/i;

/**
 * Reads a `players.id` from a route segment or query value. Route segments
 * arrive URL-decoded, so anything but a plain positive decimal is refused
 * before it reaches an API path.
 *
 * @returns The id, or `null` for anything else (including a `SteamID64`).
 */
export function parsePlayerId(raw: string | null | undefined): PlayerId | null {
  if (!raw || !PLAYER_ID_PATTERN.test(raw) || STEAM_ID_PATTERN.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) ? id : null;
}

/** Whether a value is a `SteamID64` (17 digits starting with `7656`). */
export function isSteamId(raw: string): boolean {
  return STEAM_ID_PATTERN.test(raw);
}

/** Whether a value is an EOS product user ID (32 hex characters). */
export function isEosId(raw: string): boolean {
  return EOS_ID_PATTERN.test(raw);
}

/**
 * Whether the backend resolves `raw` as a player reference by itself: the
 * `{id}` of `/players/{id}/…` and the `player_id` filters take a `players.id`,
 * a `SteamID64` or an EOS ID — but not a nickname.
 */
export function isPlayerRef(raw: string): boolean {
  return parsePlayerId(raw) !== null || isSteamId(raw) || isEosId(raw);
}

/** Panel URL of a player's profile. */
export function playerHref(id: PlayerId): string {
  return `/all-players/${id}`;
}
