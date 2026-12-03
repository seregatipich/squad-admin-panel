/**
 * Response shapes of the garnison-backend routes the players, chat and events
 * screens read. Field names, types and nullability follow the Rust structs
 * (source `file:line` per type); `Option<T>` arrives as `null`.
 *
 * RECONCILE: move into `@squad/api-client` once its `paths` cover these routes.
 */
import type { Page } from '@squad/api-client';
import type { PlayerId } from '@/lib/ids';

export type { Page };

/** RFC 3339 UTC timestamp. */
export type IsoDateTime = string;
export type Uuid = string;

/** One player of a list — `features/players/types.rs:32`. */
export interface PlayerSummary {
  id: PlayerId;
  steam_id: string | null;
  eos_id: string | null;
  /** Last nickname; `null` for a player seen only by id. */
  last_name: string | null;
  /** The `SteamID64` and EOS ID were seen with different players. */
  steam_eos_conflict: boolean;
  first_seen_at: IsoDateTime;
  last_seen_at: IsoDateTime;
}

/** A nickname of a player — `features/players/types.rs:51`. */
export interface PlayerName {
  name: string;
  first_seen_at: IsoDateTime;
  last_seen_at: IsoDateTime;
  times_seen: number;
}

/** `GET /players/{id}` — `features/players/types.rs:64` (flattens {@link PlayerSummary}). */
export interface PlayerProfile extends PlayerSummary {
  epic_id: string | null;
  be_guid: string | null;
  /** Most recent first, at most 20. */
  names: PlayerName[];
  /** Servers the player is online on now (among those the caller may read). */
  online_servers: Uuid[];
  erased_at: IsoDateTime | null;
}

/** Chat channels the game reports — `features/players/types.rs:108`. */
export const CHAT_CHANNELS = ['all', 'team', 'squad', 'admin'] as const;
export type ChatChannel = (typeof CHAT_CHANNELS)[number];

/** One chat message — `features/players/types.rs:99`. No sender name: see `players.ts` `playerNames`. */
export interface ChatDto {
  at: IsoDateTime;
  server_id: Uuid;
  event_id: number;
  player_id: PlayerId | null;
  /** `all | team | squad | admin` (a plain string on the wire). */
  channel: string;
  team_id: number | null;
  squad_id: number | null;
  message: string;
  is_flagged: boolean;
  flag_rule_ids: number[];
}

/** One `combat` row of a player's feed — `features/players/types.rs:205`. */
export interface CombatEventDto {
  server_id: Uuid;
  event_id: number;
  at: IsoDateTime;
  match_id: Uuid | null;
  /** `damage | wound | death | revive`. */
  kind: string;
  /** `players.id`; the medic of a revive. */
  attacker_id: PlayerId | null;
  /** `players.id`; the revived player of a revive. */
  victim_id: PlayerId | null;
  attacker_team: number | null;
  attacker_kit: string | null;
  victim_team: number | null;
  victim_kit: string | null;
  weapon: string | null;
  /** The wound's weapon for a death after a wound. */
  resolved_weapon: string | null;
  damage: number | null;
  /** `player | bleedout | world | ai | suicide | unknown`. */
  cause_kind: string;
  teamkill: boolean;
}

/** A participant of a combat event — `bridge-proto` `Participant`. */
export interface EventParticipant {
  role: 'attacker' | 'victim' | 'medic' | 'revived' | 'crew';
  steam_id: string | null;
  eos_id: string | null;
  team_id: number | null;
  squad_id: number | null;
  kit: string | null;
  vehicle: string | null;
  seat: string | null;
}

/** Context every event carries — `bridge-proto` `EventCtx`. */
export interface EventCtx {
  match_id: string | null;
  steam_id: string | null;
  eos_id: string | null;
  team_id: number | null;
  squad_id: number | null;
  participants: EventParticipant[];
  teamkill: boolean | null;
  by: string | null;
  backfill: boolean;
}

/** One event — `core/events.rs:157`; also the WS `event` frame and an NDJSON export line. */
export interface EventRecord {
  server_id: Uuid;
  /** Per-server id: `(server_id, id)` is the identity. */
  id: number;
  event_at: IsoDateTime;
  /** `SCREAMING_SNAKE_CASE`, one of {@link EVENT_TYPES}. */
  event_type: string;
  match_id: Uuid | null;
  /** `{ data, ctx }`; `data` depends on `event_type`. */
  payload: { data: unknown; ctx: EventCtx };
  /** Present only for callers with `history:view_ip`; absent otherwise (not `null`). */
  ip?: string | null;
}

/** `bridge-proto` `EventType` — the values `GET /events?types=` accepts. */
export const EVENT_TYPES = [
  'PLAYER_CONNECTED',
  'PLAYER_DISCONNECTED',
  'PLAYER_POSSESS',
  'PLAYER_UNPOSSESS',
  'VEHICLE_SEAT_ENTERED',
  'VEHICLE_SEAT_EXITED',
  'PLAYER_RESPAWN',
  'PLAYER_TEAM_CHANGED',
  'PLAYER_SQUAD_CHANGED',
  'PLAYER_ROLE_CHANGED',
  'PLAYER_DAMAGED',
  'PLAYER_WOUNDED',
  'PLAYER_DIED',
  'PLAYER_REVIVED',
  'VEHICLE_DAMAGED',
  'VEHICLE_DESTROYED',
  'DEPLOYABLE_DAMAGED',
  'FOB_BUILT',
  'FOB_DESTROYED',
  'RALLY_PLACED',
  'FLAG_CAPTURED',
  'MARKER_PLACED',
  'SQUAD_CREATED',
  'SQUAD_UPDATED',
  'SQUAD_DISBANDED',
  'NEW_GAME',
  'ROUND_ENDED',
  'MATCH_RESULT',
  'TICK_RATE',
  'CHAT_MESSAGE',
  'PLAYER_WARNED',
  'PLAYER_KICKED',
  'PLAYER_BANNED',
  'ADMIN_BROADCAST',
  'ADMIN_ACTION',
  'ADMIN_CAMERA',
  'EAC_ACTION',
  'RCON_COMMAND_EXECUTED',
  'UPDATED_ADMINS',
  'SNAPSHOT_PLAYERS',
  'SNAPSHOT_SQUADS',
  'SNAPSHOT_TEAMS',
  'SNAPSHOT_SERVER_INFO',
  'SERVER_INFO_UPDATED',
  'BRIDGE_STARTED',
  'BRIDGE_BACKFILL',
  'BRIDGE_GAP',
  'SERVER_CREATED',
  'SERVER_UNIT',
  'SERVER_CRASH_LOOP',
  'SERVER_MAINTENANCE',
  'SERVER_BUILD',
  'SERVER_MODS',
  'SERVER_CONFIG',
  'SERVER_REMOVED',
  'PARSER_UNMATCHED',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** A server as the players/chat/events filters need it (`GET /servers` row, trimmed). */
export interface ServerRef {
  id: Uuid;
  name: string;
}
