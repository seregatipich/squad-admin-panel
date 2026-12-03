/**
 * garnison-backend `GET /servers` rows as the panel reads them.
 * Source: crates/panel/src/features/servers/routes.rs:264 (`Server` + `ports`), `GET /servers/{id}`
 * adds `maintenance`; `GET /servers/{id}/state` (history/types.rs:43) carries the live snapshot.
 * The backend has no display name, slug, RCON state or A2S block: `name`, `observed_state` and the
 * state snapshot are the real fields.
 */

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

/** Reads a `GET /servers/{id}/state` body; `null` when it has no server info. */
export function toServerLive(raw: unknown): ServerLive | null {
  if (!isRecord(raw) || !isRecord(raw.info)) return null;
  const info = raw.info;
  const teams = Array.isArray(raw.teams) ? raw.teams : [];
  return {
    layer: typeof info.layer === 'string' ? info.layer : '',
    next_layer: typeof info.next_layer === 'string' ? info.next_layer : null,
    players: Number(info.players ?? 0) || 0,
    max_players: Number(info.max_players ?? 0) || 0,
    public_queue: Number(info.public_queue ?? 0) || 0,
    reserved_queue: Number(info.reserved_queue ?? 0) || 0,
    play_time_s: Number(info.play_time_s ?? 0) || 0,
    stale: raw.stale === true,
    teams: teams.flatMap((team) =>
      isRecord(team) && typeof team.team_id === 'number' && typeof team.faction === 'string'
        ? [{ team_id: team.team_id, faction: team.faction }]
        : [],
    ),
  };
}
