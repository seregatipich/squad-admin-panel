/**
 * Player shapes the player routes return and the web reads, declared once so an API change is a
 * compile error on both sides. Timestamps are ISO strings: the JSON the client receives.
 */

/** One player of `GET /api/v1/players`. */
export interface Player {
  id: string;
  steam_id64: string | null;
  canonical_name: string;
  eos_id: string | null;
  first_seen_at: string;
  last_seen_at: string;
  total_time_played_seconds: number;
}

/** Body of `GET /api/v1/players`: one page of `items`; `total` counts every match across pages. */
export interface PlayersResponse {
  items: Player[];
  total: number;
}

/**
 * One hit of `GET /api/v1/players/search`, with the clan the player belongs to, if any. A type
 * alias, not an interface, so the API can pass it to `db.execute<T>`, which requires an index
 * signature.
 */
export type PlayerSearchHit = {
  id: string;
  steam_id64: string | null;
  canonical_name: string;
  eos_id: string | null;
  last_seen_at: string | null;
  clan_id: string | null;
  clan_name: string | null;
};

/** Body of `GET /api/v1/players/search`. */
export interface PlayerSearchResponse {
  items: PlayerSearchHit[];
  total: number;
}
