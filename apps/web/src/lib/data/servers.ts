/**
 * Server names for the players/chat/events filters (`GET /servers`).
 * RECONCILE: replace with the servers module of the servers workstream when it lands.
 */
import { collectPages } from '@squad/api-client';
import type { Page, ServerRef } from './dto';
import { type CallOptions, getJson } from './transport';

export async function listServerRefs(): Promise<ServerRef[]> {
  const rows = await collectPages<ServerRef>({
    fetchPage: (cursor) => getJson<Page<ServerRef>>('/servers', { cursor, limit: 200 }),
  });
  return rows.map(({ id, name }) => ({ id, name }));
}

/** `PlayerRow` — `history/types.rs:19`: one online player of a server state. */
export interface StatePlayerRow {
  player_id: number | null;
  steam_id: string | null;
  eos_id: string | null;
  name: string | null;
  team_id: number | null;
  squad_id: number | null;
  kit: string | null;
  is_squad_leader: boolean;
  /** `PlayerLive`; the roster does not read it yet. */
  live: unknown | null;
}

/** `SquadUpdatedData` — `bridge-proto/src/events.rs:664`. */
export interface StateSquad {
  team_id: number;
  squad_id: number;
  name: string;
  size: number;
  locked: boolean;
  leader?: { steam_id: string | null; eos_id: string | null } | null;
}

/** `SnapshotTeam` — `bridge-proto/src/events.rs:896`. */
export interface StateTeam {
  team_id: number;
  faction: string;
  tickets?: number | null;
}

/** `ServerStateResponse` — `history/types.rs:43`, `GET /servers/{id}/state`. */
export interface ServerStateResponse {
  server_id: string;
  at: string | null;
  stale: boolean;
  last_event_id: number | null;
  match_id: string | null;
  info: unknown | null;
  teams: StateTeam[];
  squads: StateSquad[];
  players: StatePlayerRow[];
}

/** `GET /servers/{id}/state` — the live snapshot (roster, squads, teams) from the projections. */
export function getServerState(
  serverId: string,
  options?: CallOptions,
): Promise<ServerStateResponse> {
  return getJson<ServerStateResponse>(
    `/servers/${encodeURIComponent(serverId)}/state`,
    {},
    options,
  );
}
