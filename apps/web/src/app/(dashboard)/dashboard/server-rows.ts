import { apiFetch } from '@/lib/api';
import { getServerState, type ServerStateResponse } from '@/lib/data/servers';
import { type ServerLive, type ServerPorts, toServerLive } from '@/lib/server-model';
import type { ServerRow } from './types';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function portsOf(value: unknown): ServerPorts | null {
  if (!isRecord(value)) return null;
  const { game, query, beacon, rcon } = value;
  return [game, query, beacon, rcon].every((port) => typeof port === 'number')
    ? (value as unknown as ServerPorts)
    : null;
}

/** Reads one `GET /servers` row (aliased by `aliasServerBody`) and its optional live snapshot. */
export function toServerRow(raw: unknown, live: ServerLive | null): ServerRow | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.name !== 'string') return null;
  const observed = typeof raw.observed_state === 'string' ? raw.observed_state : 'unknown';
  return {
    id: raw.id,
    display_name: raw.name,
    status: typeof raw.status === 'string' ? raw.status : observed,
    observed_state: observed,
    desired_state: typeof raw.desired_state === 'string' ? raw.desired_state : 'stopped',
    slot: typeof raw.slot === 'number' ? raw.slot : null,
    ports: portsOf(raw.ports),
    build_id: typeof raw.build_id === 'string' ? raw.build_id : null,
    memory_max_mb: typeof raw.memory_max_mb === 'number' ? raw.memory_max_mb : null,
    seed_live_at: typeof raw.seed_live_at === 'number' ? raw.seed_live_at : null,
    live,
  };
}

/** Seeding progress: players below the server's `seed_live_at`, 0–100. `null` once it is live. */
export function seedingOf(
  server: Pick<ServerRow, 'live' | 'seed_live_at'>,
): { current: number; liveAt: number; pct: number } | null {
  const { live, seed_live_at: liveAt } = server;
  if (!live || !liveAt || live.players >= liveAt) return null;
  return {
    current: live.players,
    liveAt,
    pct: Math.round((live.players / liveAt) * 100),
  };
}

/** Most servers whose live state one refresh reads; a larger fleet shows the rest without it. */
export const MAX_LIVE_READS = 24;

/**
 * Builds the dashboard rows from a `GET /servers` body: a running server also gets its
 * `GET /servers/{id}/state` snapshot (a failed read leaves that server without live data, it
 * never fails the list).
 */
export async function loadServerRows(
  body: unknown,
  readState: (serverId: string) => Promise<ServerStateResponse>,
): Promise<ServerRow[]> {
  const items = isRecord(body) && Array.isArray(body.items) ? body.items : [];
  let reads = 0;
  const rows = await Promise.all(
    items.map(async (item) => {
      const running = isRecord(item) && item.observed_state === 'running';
      let live: ServerLive | null = null;
      if (running && typeof item.id === 'string' && reads < MAX_LIVE_READS) {
        reads += 1;
        live = await readState(item.id).then(toServerLive, () => null);
      }
      return toServerRow(item, live);
    }),
  );
  return rows.flatMap((row) => (row ? [row] : []));
}

/** `GET /servers` plus the state of each running server, for pages that poll the fleet. */
export async function fetchServerRows(signal: AbortSignal): Promise<{ items: ServerRow[] }> {
  const body = await apiFetch<unknown>('/api/v1/servers?limit=200', { signal });
  return {
    items: await loadServerRows(body, (id) => getServerState(id, { signal })),
  };
}
