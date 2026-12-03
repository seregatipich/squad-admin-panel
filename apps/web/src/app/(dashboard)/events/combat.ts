import type { EVENT_TYPES } from '@/lib/data/dto';

/**
 * garnison-backend has no combat log feed across a server (only `GET /players/{id}/combat`),
 * so «Боевой лог» is the events journal narrowed to these types.
 */
export const COMBAT_EVENT_TYPES = [
  'PLAYER_DAMAGED',
  'PLAYER_WOUNDED',
  'PLAYER_DIED',
  'PLAYER_REVIVED',
] as const satisfies readonly (typeof EVENT_TYPES)[number][];

/** Journal URL showing combat events, of one server when `serverId` is given. */
export function combatJournalHref(serverId?: string): string {
  const kinds = `kinds=${COMBAT_EVENT_TYPES.join(',')}`;
  return serverId ? `/servers/${serverId}/events?${kinds}` : `/events?${kinds}`;
}
