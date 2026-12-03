/**
 * Matches domain: `GET /matches`, `GET /matches/{id}` (+ `/players`, `/combat`) and `GET /layers`.
 * DTOs are hand-written from `crates/panel/src/features/matches/types.rs` (garnison-backend).
 */
import { collectPages } from '@squad/api-client';
import type { PlayerId } from '@/lib/ids';
import type { Page } from './dto';
import { type CallOptions, getJson } from './transport';

/** Largest `limit` of the match lists (`matches/service.rs:24`). */
export const MATCHES_MAX_LIMIT = 200;

/** `RnsSummary` — `matches/types.rs:62`: the `RNSquadJS` result. */
export interface RnsSummary {
  winner_team: number;
  /** Remaining tickets of teams 1 and 2. */
  tickets: number[];
}

/** `end_reason` values — `matches/types.rs:84`. */
export type MatchEndReason =
  | 'round_ended'
  | 'server_stopped'
  | 'bridge_gap'
  | 'new_game'
  | 'timeout';

/** `MatchDto` — `matches/types.rs:73`. `started_at` is `null` for a match known only from its result. */
export interface MatchDto {
  id: string;
  server_id: string;
  layer: string;
  game_mode: string | null;
  started_at: string | null;
  /** `null` while the match runs. */
  ended_at: string | null;
  ended_normally: boolean | null;
  end_reason: MatchEndReason | string | null;
  /** `null` for a draw or an abnormal end. */
  winner_team: number | null;
  tickets: number[] | null;
  rns: RnsSummary | null;
}

/** `MatchTeam` — `matches/types.rs:102`. */
export interface MatchTeam {
  team_id: number;
  faction: string;
}

/** `GET /matches/{id}` — `MatchDetail`, `matches/types.rs:111` (the match fields are flattened). */
export interface MatchDetail extends MatchDto {
  teams: MatchTeam[];
}

/** `MatchCombat` — `matches/types.rs:121`. */
export interface MatchCombat {
  kills: number;
  deaths: number;
  wounds_dealt: number;
  wounds_received: number;
  revives_given: number;
  revives_received: number;
  teamkills: number;
  damage_dealt: number;
  damage_received: number;
  vehicles_destroyed: number;
  vehicles_lost: number;
  deployables_destroyed: number;
  squad_lead_seconds: number;
}

/** `MatchPlayer` — `matches/types.rs:153`. Combat and `RNSquadJS` points may each be missing. */
export interface MatchPlayer {
  player_id: PlayerId;
  team_id: number | null;
  combat: MatchCombat | null;
  points: number | null;
  rating_before: number | null;
  rating_after: number | null;
}

/** `FEED_TYPES` — `matches/service.rs:27`. */
export const MATCH_FEED_TYPES = [
  'damage',
  'wound',
  'death',
  'revive',
  'vehicle_damaged',
  'vehicle_destroyed',
  'deployable_damaged',
  'deployable_destroyed',
  'fob_built',
  'rally_placed',
  'flag_captured',
  'marker_placed',
] as const;
export type MatchFeedType = (typeof MATCH_FEED_TYPES)[number];

/** `MatchCombatEvent` — `matches/types.rs:170`. */
export interface MatchCombatEvent {
  source: 'combat' | 'vehicle' | 'deployable' | 'objective' | string;
  type: MatchFeedType | string;
  event_id: number;
  at: string;
  attacker_id: PlayerId | null;
  victim_id: PlayerId | null;
  weapon: string | null;
  damage: number | null;
  teamkill: boolean;
  target: string | null;
}

/** `LayerDto` — `matches/types.rs:196`. */
export interface LayerDto {
  code: string;
  name: string;
  map: string;
  game_mode: string;
}

/**
 * Query of `GET /matches` (`matches/types.rs:12`, `deny_unknown_fields`). Without `from` the
 * backend lists the last 24 hours and refuses windows over 366 days; order is fixed: newest first.
 */
export interface MatchesQuery {
  /** RFC 3339, on `started_at`. */
  readonly from?: string;
  readonly to?: string;
  /** A server UUID. */
  readonly serverId?: string;
  /** A layer `code` (see {@link listLayers}). */
  readonly layer?: string;
  /** `players.id`, `SteamID64` or EOS ID — no nickname. */
  readonly playerId?: string;
  readonly cursor?: string | null;
  readonly limit?: number;
}

export function listMatches(
  query: MatchesQuery = {},
  options?: CallOptions,
): Promise<Page<MatchDto>> {
  return getJson<Page<MatchDto>>(
    '/matches',
    {
      from: query.from,
      to: query.to,
      server_id: query.serverId,
      layer: query.layer,
      player_id: query.playerId,
      cursor: query.cursor,
      limit: query.limit,
    },
    options,
  );
}

/** `GET /matches/{id}` — 400 `invalid_path_parameter` for a non-UUID, 404 for an unknown match. */
export function getMatch(id: string, options?: CallOptions): Promise<MatchDetail> {
  return getJson<MatchDetail>(`/matches/${encodeURIComponent(id)}`, undefined, options);
}

/** `GET /matches/{id}/players` — every player of the match, unpaged. */
export function listMatchPlayers(id: string, options?: CallOptions): Promise<MatchPlayer[]> {
  return getJson<MatchPlayer[]>(`/matches/${encodeURIComponent(id)}/players`, undefined, options);
}

/** Query of `GET /matches/{id}/combat` (`matches/types.rs:32`). */
export interface MatchCombatQuery {
  readonly playerId?: string;
  readonly weapon?: string;
  readonly types?: readonly MatchFeedType[];
  /** `true`: only teamkills; `false`: everything else. */
  readonly teamkill?: boolean;
  readonly cursor?: string | null;
  readonly limit?: number;
}

/** `GET /matches/{id}/combat` — the feed, oldest first. */
export function listMatchCombat(
  id: string,
  query: MatchCombatQuery = {},
  options?: CallOptions,
): Promise<Page<MatchCombatEvent>> {
  return getJson<Page<MatchCombatEvent>>(
    `/matches/${encodeURIComponent(id)}/combat`,
    {
      player_id: query.playerId,
      weapon: query.weapon,
      type: query.types && query.types.length > 0 ? query.types.join(',') : undefined,
      teamkill: query.teamkill,
      cursor: query.cursor,
      limit: query.limit,
    },
    options,
  );
}

/** `GET /layers` — layers seen at match starts, by code (a few hundred at most). */
export function listLayers(options?: CallOptions): Promise<LayerDto[]> {
  return collectPages<LayerDto>({
    fetchPage: (cursor) =>
      getJson<Page<LayerDto>>('/layers', { cursor, limit: MATCHES_MAX_LIMIT }, options),
    maxPages: 5,
  });
}

/** Stable identity of a list row. */
export function matchKey(match: Pick<MatchDto, 'id'>): string {
  return match.id;
}
