import type { FastifyRequest } from 'fastify';

/**
 * Whether the caller may see player IP addresses (ALT-8, #126). Read from the
 * effective permission set, so an API token only sees IPs when its scopes
 * include `player:view_ips`.
 */
export function canViewIps(req: FastifyRequest): boolean {
  return req.user?.permissions.permissions.has('player:view_ips') ?? false;
}

/**
 * Whether the caller may see players' Steam and EOS ids (`player:view`, whose
 * catalogue label is «Список игроков, ник, SteamID»). Read from the effective
 * permission set: a session role with `panel_access` always holds it, so in
 * practice this narrows API tokens scoped to `events:view` alone.
 */
export function canViewPlayerIds(req: FastifyRequest): boolean {
  return req.user?.permissions.permissions.has('player:view') ?? false;
}

/** What an event payload may reveal to one caller; see {@link eventVisibility}. */
export interface EventVisibility {
  /** `player:view_ips`: the payload's top-level `ip`. */
  ips: boolean;
  /** `player:view`: Steam/EOS ids, the polled roster and a `player` actor's id. */
  playerIds: boolean;
}

/** The caller's {@link EventVisibility}, from the effective permission set. */
export function eventVisibility(req: FastifyRequest): EventVisibility {
  return { ips: canViewIps(req), playerIds: canViewPlayerIds(req) };
}

/** Payload keys that carry a player's platform id, at any depth (`squad.*` nests them). */
const PLAYER_ID_KEYS: ReadonlySet<string> = new Set(['steam_id64', 'eos_id']);

/**
 * Platform ids embedded in free text, e.g. the `rcon.admin_command` summary
 * Squad logs as `Kicked player 3. [Online IDs= EOS: <32 hex> steam: <17 digits>]`.
 */
const EMBEDDED_PLAYER_ID = /\b(?:\d{17}|[0-9a-f]{32})\b/gi;

/** What {@link redactEventPayload} writes in place of an id found inside a string. */
export const REDACTED_ID = '[redacted]';

function redactPlayerIdsDeep(value: unknown): unknown {
  if (typeof value === 'string') return value.replace(EMBEDDED_PLAYER_ID, REDACTED_ID);
  if (Array.isArray(value)) return value.map(redactPlayerIdsDeep);
  if (value === null || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    out[key] = PLAYER_ID_KEYS.has(key) ? null : redactPlayerIdsDeep(inner);
  }
  return out;
}

/**
 * Returns `payload` as the caller may see it. Event shapes are those of
 * `packages/shared-types/src/events.ts`; the redaction is shape-agnostic so a
 * payload without a registered schema is covered too.
 *
 * - Without `ips`: a top-level `ip` (`player.connected`, `banip.matched`) is
 *   nulled (#10) rather than deleted, so the payload keeps its schema's keys.
 * - Without `playerIds`: every `steam_id64`/`eos_id` key, at any depth
 *   (`squad.*` player refs, `moderation.*`, `externalban.matched`), is nulled;
 *   the `rcon.players_polled` roster becomes an empty list; and SteamID64/EOS
 *   ids inside strings (the `rcon.admin_command` summary) are replaced with
 *   {@link REDACTED_ID}.
 *
 * @param type - The event's `kind`/`type`.
 * @param payload - The stored payload; never mutated.
 * @param visibility - What the caller may see ({@link eventVisibility}).
 * @returns The payload itself when nothing is withheld, else a redacted copy.
 */
export function redactEventPayload(
  type: string,
  payload: unknown,
  visibility: EventVisibility,
): unknown {
  let out = payload;
  if (!visibility.playerIds) {
    out = redactPlayerIdsDeep(out);
    if (type === 'rcon.players_polled' && isRecord(out) && 'players' in out) {
      out = { ...out, players: [] };
    }
  }
  if (!visibility.ips && isRecord(out) && 'ip' in out) {
    out = { ...out, ip: null };
  }
  return out;
}

/**
 * Returns a flat record (a `chat.message` live frame's data) with its
 * top-level `steam_id64`/`eos_id` fields nulled unless the caller holds
 * `player:view`. Unlike {@link redactEventPayload} it leaves free text alone, so
 * the chat line and nickname the REST archive returns are not rewritten.
 *
 * @param row - The record to filter; never mutated.
 * @param playerIds - Whether the caller may see player ids ({@link EventVisibility.playerIds}).
 * @returns `row` itself when nothing is withheld, else a copy.
 */
export function redactPlayerIdFields<T extends object>(row: T, playerIds: boolean): T {
  if (playerIds) return row;
  const out = { ...row } as Record<string, unknown>;
  for (const key of PLAYER_ID_KEYS) {
    if (key in out) out[key] = null;
  }
  return out as T;
}

/**
 * The id of an event's actor as the caller may see it: a `player` actor's id
 * is the player's EOS id (squad history), so it is withheld without
 * `playerIds`. Panel-user (`user`) actor ids are panel player uuids and stay.
 */
export function redactActorId(
  actorKind: string | null,
  actorId: string | null,
  visibility: EventVisibility,
): string | null {
  if (actorKind === 'player' && !visibility.playerIds) return null;
  return actorId;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
