/** Combat domain: `GET /players/{id}/combat` (the only combat feed the backend has). */
import type { PlayerId } from '@/lib/ids';
import type { CombatEventDto, Page } from './dto';
import { type CallOptions, getJson } from './transport';

/** Largest `limit` of the player combat feed. */
export const COMBAT_MAX_LIMIT = 200;

export interface PlayerCombatQuery {
  readonly cursor?: string | null;
  readonly limit?: number;
}

/** Newest first. */
export function listPlayerCombat(
  player: PlayerId | string,
  query: PlayerCombatQuery = {},
  options?: CallOptions,
): Promise<Page<CombatEventDto>> {
  return getJson<Page<CombatEventDto>>(
    `/players/${encodeURIComponent(String(player))}/combat`,
    { cursor: query.cursor, limit: query.limit },
    options,
  );
}

export type CombatTab = 'frags' | 'deaths' | 'teamkills';

/**
 * A player's tab of the feed. The backend returns every row the player took part in, so the
 * tab is cut client-side: kills of the player (not teamkills), his deaths, his teamkills.
 */
export function combatTabRows(
  rows: readonly CombatEventDto[],
  player: PlayerId,
  tab: CombatTab,
): CombatEventDto[] {
  return rows.filter((row) => {
    if (row.kind !== 'death') return false;
    if (tab === 'deaths') return row.victim_id === player;
    if (row.attacker_id !== player) return false;
    return tab === 'teamkills' ? row.teamkill : !row.teamkill;
  });
}
