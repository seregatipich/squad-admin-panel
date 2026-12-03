/**
 * Events domain: `GET /events` and `GET /players/{id}/events`.
 * The NDJSON export (`Accept: application/x-ndjson`) waits for a text/accept
 * option in the shared client (`apiFetch` always asks for JSON).
 */
import type { PlayerId } from '@/lib/ids';
import type { EventRecord, Page } from './dto';
import { type CallOptions, getJson, getNdjson, type Query } from './transport';

/** Largest `limit` of `GET /events` (`history/service.rs:29`). */
export const EVENTS_MAX_LIMIT = 1000;

/**
 * Query of `GET /events` (`history/types.rs:69`). Newest first, always;
 * without `from` the last 24 hours before `to`; at most 366 days (the
 * export with `history:export` is unbounded).
 */
export interface EventsQuery {
  readonly serverId?: string;
  /** `players.id` only (`history/service.rs:125`); see `resolvePlayerId`. */
  readonly playerId?: PlayerId | string;
  /** `EVENT_TYPES` values; empty means all. */
  readonly types?: readonly string[];
  readonly from?: string;
  readonly to?: string;
  readonly cursor?: string | null;
  readonly limit?: number;
}

function toQuery(query: EventsQuery): Query {
  return {
    server_id: query.serverId,
    player_id: query.playerId === undefined ? undefined : String(query.playerId),
    types: query.types && query.types.length > 0 ? query.types.join(',') : undefined,
    from: query.from,
    to: query.to,
    cursor: query.cursor,
    limit: query.limit,
  };
}

export function listEvents(
  query: EventsQuery = {},
  options?: CallOptions,
): Promise<Page<EventRecord>> {
  return getJson<Page<EventRecord>>('/events', toQuery(query), options);
}

/**
 * `GET /events` with `Accept: application/x-ndjson` — every row of the window, one JSON
 * object per line, no paging (`history/routes.rs:82`). `cursor` and `limit` do not apply.
 * The backend does not bound it: callers keep the window to what the operator filtered.
 */
export async function exportEvents(
  query: Omit<EventsQuery, 'cursor' | 'limit'> = {},
  options?: CallOptions,
): Promise<Blob> {
  const response = await getNdjson('/events', toQuery(query), options);
  return new Blob([await response.arrayBuffer()], { type: 'application/x-ndjson' });
}

/** `GET /players/{id}/events` — the same rows as `GET /events?player_id=`. */
export function listPlayerEvents(
  player: PlayerId | string,
  query: Omit<EventsQuery, 'playerId'> = {},
  options?: CallOptions,
): Promise<Page<EventRecord>> {
  return getJson<Page<EventRecord>>(
    `/players/${encodeURIComponent(String(player))}/events`,
    toQuery(query),
    options,
  );
}

/** Stable identity of an event row. */
export function eventKey(event: Pick<EventRecord, 'server_id' | 'id'>): string {
  return `${event.server_id}:${event.id}`;
}
