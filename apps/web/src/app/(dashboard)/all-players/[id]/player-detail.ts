import type { RoleColor } from '@squad/shared-config/role-colors';
import type { PlayerClan } from './ClanWidget';
import type { SteamSnapshot } from './SteamProfileSection';

interface Player extends SteamSnapshot {
  id: string;
  steam_id64: string | null;
  canonical_name: string;
  eos_id: string | null;
  first_seen_at: string;
  last_seen_at: string;
  total_time_played_seconds: number;
}

export interface NameHistory {
  name: string;
  name_normalized: string;
  first_seen_at: string;
  last_seen_at: string;
  observation_count: number;
}

export interface IpHistory {
  ip: string;
  country_code: string | null;
  country_name: string | null;
  region: string | null;
  city: string | null;
  timezone_offset: string | null;
  latitude: number | null;
  longitude: number | null;
  first_seen_at: string;
  last_seen_at: string;
  observation_count: number;
  /** Other players seen on this IP (`0` when none). */
  other_accounts?: number;
  /** The other player seen on this IP most recently, or `null`. */
  other_player_id?: string | null;
}

export interface CountryLocation {
  country_code: string;
  country_name: string | null;
  last_seen_at: string;
}

export interface PlayerResponse {
  player: Player;
  clan: PlayerClan | null;
  names: NameHistory[];
  ips: IpHistory[];
  locations: CountryLocation[];
  ips_visible: boolean;
  geo_configured: boolean;
}

/** `GET`/`PUT`/`DELETE` path of one player's panel role. */
export function playerRolePath(playerId: string): string {
  return `/api/v1/players/${playerId}/role`;
}

/**
 * How long the role read is shared between the whitelist toggle and the role
 * card. Short, because a role also changes from other screens; a mutation here
 * drops it at once.
 */
export const PLAYER_ROLE_TTL_MS = 5_000;

export interface SingleRole {
  id: string;
  name: string;
  color: RoleColor;
  is_system_role: boolean;
  role_expires_at: string | null;
  role_comment: string | null;
  /** When the role was assigned through the panel (latest audit row), or `null`/absent. */
  assigned_at?: string | null;
  /** Who assigned it, or `null`/absent. */
  assigned_by_name?: string | null;
}
