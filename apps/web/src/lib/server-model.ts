/**
 * garnison-backend `GET /servers` rows as the panel reads them.
 * Source: crates/panel/src/features/servers/routes.rs:264 (`Server` + `ports`), `GET /servers/{id}`
 * adds `maintenance`; `GET /servers/{id}/state` (history/types.rs:43) carries the live snapshot.
 * The backend has no display name, slug, RCON state or A2S block: `name`, `observed_state` and the
 * state snapshot are the real fields.
 */

import type { ServerStateResponse } from './data/servers';

export interface ServerPorts {
  game: number;
  query: number;
  beacon: number;
  rcon: number;
}

/** Live part of a server read from `GET /servers/{id}/state`. */
export interface ServerLive {
  /** Current layer, e.g. `Narva_RAAS_v1`; `''` when the bridge sent none. */
  layer: string;
  next_layer: string | null;
  players: number;
  max_players: number;
  public_queue: number;
  reserved_queue: number;
  /** Seconds of the running match. */
  play_time_s: number;
  /** Live data may lag: no bridge connection, or not caught up yet. */
  stale: boolean;
  teams: { team_id: number; faction: string }[];
}

/** Old status vocabulary the panel's badges use, from `observed_state`. */
const STATUS_OF_STATE: Record<string, string> = {
  crashed: 'failed',
  creating: 'installing',
  removing: 'stopping',
  removed: 'stopped',
};

export function statusOfObservedState(state: string): string {
  return STATUS_OF_STATE[state] ?? state;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Adds the two names the shared pickers read (`display_name`, `status`) to one backend row. */
function aliasServer(row: unknown): unknown {
  if (!isRecord(row) || typeof row.name !== 'string') return row;
  const next: Record<string, unknown> = { ...row };
  if (next.display_name === undefined) next.display_name = row.name;
  if (next.status === undefined && typeof row.observed_state === 'string') {
    next.status = statusOfObservedState(row.observed_state);
  }
  return next;
}

const LIST_PATH = /^\/api\/v1\/servers(\?|$)/;
const DETAIL_PATH = /^\/api\/v1\/servers\/[0-9a-fA-F-]{36}(\?|$)/;

/**
 * Applied to every decoded API body: a `GET /servers` page or a `GET /servers/{id}` row gets
 * `display_name` (= `name`) and `status` (= `observed_state`, old vocabulary) so the ~20 pickers
 * and filters keep working. Nothing else changes; other paths pass through.
 */
export function aliasServerBody(path: string, body: unknown): unknown {
  if (DETAIL_PATH.test(path)) return aliasServer(body);
  if (LIST_PATH.test(path) && isRecord(body) && Array.isArray(body.items)) {
    return { ...body, items: body.items.map(aliasServer) };
  }
  return body;
}

/**
 * The live part of a `GET /servers/{id}/state` snapshot ({@link ServerStateResponse}, read with
 * `getServerState` from `lib/data/servers.ts`); `null` when the bridge has not reported the
 * server info yet.
 */
export function toServerLive(state: ServerStateResponse | null | undefined): ServerLive | null {
  const info = state?.info;
  if (!state || !info) return null;
  return {
    layer: info.layer ?? '',
    next_layer: info.next_layer ?? null,
    players: info.players ?? 0,
    max_players: info.max_players ?? 0,
    public_queue: info.public_queue ?? 0,
    reserved_queue: info.reserved_queue ?? 0,
    play_time_s: info.play_time_s ?? 0,
    stale: state.stale === true,
    teams: (state.teams ?? []).map(({ team_id, faction }) => ({ team_id, faction })),
  };
}
