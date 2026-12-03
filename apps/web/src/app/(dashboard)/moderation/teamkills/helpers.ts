import type { EventRecord } from '@/lib/data/dto';

/** One teamkill: a `PLAYER_DIED` event whose `ctx.teamkill` is set. */
export interface TeamkillRow {
  key: string;
  at: string;
  serverId: string;
  /** SteamID64 (or EOS ID) of the killer; the log carries no nicknames. */
  killer: string | null;
  victim: string | null;
  weapon: string | null;
}

/** Event types that can hold a teamkill. */
export const TEAMKILL_EVENT_TYPES = ['PLAYER_DIED'] as const;

/** Rows scanned per request and how many pages one «load» may scan before it stops to ask. */
export const SCAN_LIMIT = 200;
export const MAX_SCAN_PAGES = 10;
/** Teamkills one scan tries to collect before it stops. */
export const TARGET_ROWS = 50;

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/**
 * `GET /events` cannot filter on `ctx.teamkill`, so the flag is read client-side.
 * `null` for any event that is not a teamkill.
 */
export function teamkillRow(event: EventRecord): TeamkillRow | null {
  if (event.event_type !== 'PLAYER_DIED' || event.payload.ctx.teamkill !== true) return null;
  const { participants } = event.payload.ctx;
  const idOf = (role: 'attacker' | 'victim') => {
    const found = participants.find((p) => p.role === role);
    return found ? (found.steam_id ?? found.eos_id) : null;
  };
  const data = event.payload.data;
  const record = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
  return {
    key: `${event.server_id}:${event.id}`,
    at: event.event_at,
    serverId: event.server_id,
    killer: idOf('attacker'),
    victim: idOf('victim'),
    weapon: str(record.resolved_weapon) ?? str(record.weapon),
  };
}
