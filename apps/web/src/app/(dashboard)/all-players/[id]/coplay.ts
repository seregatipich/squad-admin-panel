import type { PlayerId } from '@/lib/ids';
import { isFiniteNumber, isNullableString, isRecord } from '@/lib/json-guards';

/** `CoplayPartner` (`players/types.rs:591`): a player often online together on one server. */
export interface CoplayPartner {
  player_id: PlayerId;
  last_name: string | null;
  minutes_together: number;
  minutes_same_team: number;
  last_together_at: string;
}

/** `GET /players/{id}/coplay` — the backend's top list over 90 days; it takes no query. */
export function coplayUrl(playerId: string): string {
  return `/api/v1/players/${encodeURIComponent(playerId)}/coplay`;
}

function isCoplayPartner(value: unknown): value is CoplayPartner {
  return (
    isRecord(value) &&
    isFiniteNumber(value.player_id) &&
    isNullableString(value.last_name) &&
    isFiniteNumber(value.minutes_together) &&
    isFiniteNumber(value.minutes_same_team) &&
    typeof value.last_together_at === 'string'
  );
}

/** The partners of a decoded coplay body (a bare array), or `null` when its shape is wrong. */
export function parseCoplayPartners(json: unknown): CoplayPartner[] | null {
  if (!Array.isArray(json) || !json.every(isCoplayPartner)) return null;
  return json;
}
