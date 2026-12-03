/** Players domain: `GET /players`, `GET /players/{id}` and nickname resolution. */
import { collectPages } from '@squad/api-client';
import { ApiError } from '@/lib/api';
import { isPlayerRef, type PlayerId, parsePlayerId } from '@/lib/ids';
import type { Page, PlayerProfile, PlayerSummary } from './dto';
import { type CallOptions, getJson } from './transport';

/** Largest `limit` of `GET /players` (`players/routes.rs:40`). */
export const PLAYERS_MAX_LIMIT = 200;

/** Query of `GET /players` (`players/types.rs:17`). The order is fixed: newest player first. */
export interface PlayersListQuery {
  /** Nickname part (incl. history), `SteamID64`, EOS ID, or an IP (`players:view_ip`). */
  readonly q?: string;
  /** Only players seen on this server. */
  readonly serverId?: string;
  /** `true`: only players online now; `false`: only offline ones. */
  readonly online?: boolean;
  readonly cursor?: string | null;
  readonly limit?: number;
}

export function listPlayers(
  query: PlayersListQuery = {},
  options?: CallOptions,
): Promise<Page<PlayerSummary>> {
  const q = query.q?.trim();
  return getJson<Page<PlayerSummary>>(
    '/players',
    {
      q,
      server_id: query.serverId,
      online: query.online,
      cursor: query.cursor,
      limit: query.limit,
    },
    options,
  );
}

/** `GET /players/{id}`; `ref` is a `players.id`, a `SteamID64` or an EOS ID. */
export function getPlayer(ref: PlayerId | string, options?: CallOptions): Promise<PlayerProfile> {
  return getJson<PlayerProfile>(`/players/${encodeURIComponent(String(ref))}`, undefined, options);
}

/** `GET /players/{id}/dossier` — the profile, combat, presence, live state, bans, marks and roles at once. */
export function playerDossierPath(id: PlayerId): string {
  return `/api/v1/players/${id}/dossier`;
}

/** `GET /players/{id}/ips` (`players:view_ip`). */
export function playerIpsPath(id: PlayerId): string {
  return `/api/v1/players/${id}/ips`;
}

/**
 * Name shown for a player who may have no nickname yet (`last_name`/`name` is `null` until a
 * `PLAYER_CONNECTED` event is recorded, `players/projection.rs:392`): the nickname, else the
 * labelled SteamID64, else the labelled EOS ID, else `fallback`.
 */
export function nameOrIdentity(
  name: string | null | undefined,
  steamId: string | null | undefined,
  eosId: string | null | undefined,
  fallback: string,
): string {
  if (name) return name;
  if (steamId) return `Steam ${steamId}`;
  if (eosId) return `EOS ${eosId}`;
  return fallback;
}

/** Name shown for a player: last nickname, else the labelled platform id, else `#id`. */
export function playerLabel(
  player: Pick<PlayerSummary, 'id' | 'last_name' | 'steam_id' | 'eos_id'>,
): string {
  return nameOrIdentity(player.last_name, player.steam_id, player.eos_id, `#${player.id}`);
}

/**
 * What a free-text «player» filter means for a route's `player_id`: `/chat`
 * takes an id, `SteamID64` or EOS ID (no nickname), `/events` only `players.id`
 * (see {@link resolvePlayerId}).
 */
export type PlayerRefResolution =
  | { readonly kind: 'none' }
  | { readonly kind: 'ref'; readonly ref: string }
  | { readonly kind: 'unknown'; readonly input: string }
  | {
      readonly kind: 'ambiguous';
      readonly input: string;
      readonly candidates: readonly PlayerSummary[];
    };

const CANDIDATE_LIMIT = 6;

/**
 * Resolves a filter input to a player reference. An id, `SteamID64` or EOS ID
 * passes as is; a nickname is looked up with `GET /players?q=` and used only
 * when exactly one player matches, so a moderator never reads someone else's
 * history by accident.
 */
export async function resolvePlayerRef(
  input: string,
  options?: CallOptions,
): Promise<PlayerRefResolution> {
  const text = input.trim();
  if (text === '') return { kind: 'none' };
  if (isPlayerRef(text)) return { kind: 'ref', ref: text };
  const page = await listPlayers({ q: text, limit: CANDIDATE_LIMIT }, options);
  const exact = page.items.filter((p) => p.last_name?.toLowerCase() === text.toLowerCase());
  const only = exact.length === 1 ? exact[0] : page.items.length === 1 ? page.items[0] : undefined;
  if (only) return { kind: 'ref', ref: String(only.id) };
  if (page.items.length === 0) return { kind: 'unknown', input: text };
  return { kind: 'ambiguous', input: text, candidates: page.items };
}

/**
 * {@link resolvePlayerRef} for routes whose `player_id` is `players.id` only
 * (`GET /events`, `history/service.rs:125`): a SteamID64 or EOS ID is turned
 * into the id through `GET /players/{ref}` (404 — unknown player). A SteamID64
 * must not go through as is: it parses as an integer and silently matches nobody.
 */
export async function resolvePlayerId(
  input: string,
  options?: CallOptions,
): Promise<PlayerRefResolution> {
  const resolved = await resolvePlayerRef(input, options);
  if (resolved.kind !== 'ref' || parsePlayerId(resolved.ref) !== null) return resolved;
  try {
    const player = await getPlayer(resolved.ref, options);
    return { kind: 'ref', ref: String(player.id) };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return { kind: 'unknown', input: input.trim() };
    }
    throw error;
  }
}

const nameCache = new Map<PlayerId, Promise<string | null>>();
const NAME_CONCURRENCY = 6;

/**
 * Nicknames for rows that carry only a `player_id` (`ChatDto` has no name).
 * Each id is fetched once per page load (`GET /players/{id}`), at most
 * {@link NAME_CONCURRENCY} at a time; a failed lookup yields `null` and is retried next time.
 */
export async function playerNames(
  ids: Iterable<PlayerId>,
): Promise<ReadonlyMap<PlayerId, string | null>> {
  const unique = [...new Set(ids)];
  const missing = unique.filter((id) => !nameCache.has(id));
  for (let i = 0; i < missing.length; i += NAME_CONCURRENCY) {
    const batch = missing.slice(i, i + NAME_CONCURRENCY).map((id) => {
      const lookup = getPlayer(id)
        .then((p) => playerLabel(p))
        .catch(() => {
          nameCache.delete(id);
          return null;
        });
      nameCache.set(id, lookup);
      return lookup;
    });
    await Promise.all(batch);
  }
  const entries = await Promise.all(
    unique.map(async (id) => [id, (await nameCache.get(id)) ?? null] as const),
  );
  return new Map(entries);
}

/** Drops cached nicknames (tests, or after a rename is known). */
export function clearPlayerNames(): void {
  nameCache.clear();
}

/** Every player matching `q`, for a small picker (stops after `maxPages`). */
export function searchAllPlayers(q: string, maxPages = 2): Promise<PlayerSummary[]> {
  return collectPages({
    fetchPage: (cursor) => listPlayers({ q, cursor, limit: PLAYERS_MAX_LIMIT }),
    maxPages,
  });
}
