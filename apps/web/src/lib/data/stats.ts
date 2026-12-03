/**
 * Stats domain: `GET /leaderboards` and `GET /seasons`. DTOs are hand-written from
 * `crates/panel/src/features/stats/types.rs` (garnison-backend).
 */
import { collectPages } from '@squad/api-client';
import type { PlayerId } from '@/lib/ids';
import type { Page } from './dto';
import { type CallOptions, getJson, sendJson } from './transport';

/** `LeaderboardPeriod` — `stats/types.rs:13`; the query value is the same snake_case word. */
export const LEADERBOARD_PERIODS = ['day', 'week', 'month', 'season', 'all'] as const;
export type LeaderboardPeriod = (typeof LEADERBOARD_PERIODS)[number];

/** `Metric` — `stats/types.rs:56` (`Metric::ALL`, types.rs:81). */
export const LEADERBOARD_METRICS = [
  'kills',
  'deaths',
  'kd',
  'damage',
  'revives',
  'vehicles_destroyed',
  'playtime',
  'points',
  'rating',
] as const;
export type LeaderboardMetric = (typeof LEADERBOARD_METRICS)[number];

/** `Place` — `stats/types.rs:142`. `value` is seconds for `playtime`. */
export interface LeaderboardPlace {
  rank: number;
  player_id: PlayerId;
  /** Last known nickname; `[erased]` for erased players. */
  name: string | null;
  value: number;
}

/** `GET /leaderboards` — `LeaderboardDto`, `stats/types.rs:155`: the top 100 of one metric. */
export interface LeaderboardDto {
  period: LeaderboardPeriod;
  /** Start of the day, week or month; `null` for seasons and `all`. */
  period_start: string | null;
  season_id: number | null;
  server_id: string | null;
  metric: LeaderboardMetric;
  /** `null` while the board has not been computed. */
  computed_at: string | null;
  /** The season closed and the board no longer changes. */
  frozen: boolean;
  rows: LeaderboardPlace[];
}

/** `SeasonState` — `stats/types.rs:176`. */
export type SeasonState = 'upcoming' | 'active' | 'closed';

/** `SeasonDto` — `stats/types.rs:196`. */
export interface SeasonDto {
  id: number;
  name: string;
  state: SeasonState;
  starts_at: string;
  ends_at: string;
  frozen_at: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * Query of `GET /leaderboards` (`stats/types.rs:115`, `deny_unknown_fields`). `period` and `metric`
 * are required (400 without them). `seasonId` applies to `period=season` only (default: the active
 * season, 404 when there is none); `periodStart` to day, week and month only.
 */
export interface LeaderboardQuery {
  readonly period: LeaderboardPeriod;
  readonly metric: LeaderboardMetric;
  /** A server UUID; default: all servers. */
  readonly serverId?: string;
  readonly seasonId?: number;
  /** Any time inside the day, week or month. */
  readonly periodStart?: string;
}

export function getLeaderboard(
  query: LeaderboardQuery,
  options?: CallOptions,
): Promise<LeaderboardDto> {
  return getJson<LeaderboardDto>(
    '/leaderboards',
    {
      period: query.period,
      metric: query.metric,
      server_id: query.serverId,
      season_id: query.seasonId,
      period_start: query.periodStart,
    },
    options,
  );
}

/** `GET /seasons`, newest first (`stats/service.rs:480`). */
export function listSeasons(options?: CallOptions): Promise<SeasonDto[]> {
  return collectPages<SeasonDto>({
    fetchPage: (cursor) => getJson<Page<SeasonDto>>('/seasons', { cursor, limit: 200 }, options),
    maxPages: 3,
  });
}

/** Body of `POST /seasons` — `NewSeason`, `stats/types.rs:230`; the season starts `upcoming`. */
export interface NewSeason {
  /** 1 to 100 printable characters (`stats/service.rs:457, MAX_NAME :50`). */
  name: string;
  starts_at: string;
  /** Exclusive; after `starts_at`. */
  ends_at: string;
}

/**
 * Body of `PATCH /seasons/{id}` — `SeasonPatch`, `stats/types.rs:245`. `state` moves
 * `upcoming → active → closed`; a closed season only takes a new `name`.
 */
export interface SeasonPatch {
  name?: string;
  starts_at?: string;
  ends_at?: string;
  state?: SeasonState;
}

/** `POST /seasons` (`stats:manage`, audited `seasons.create`; `201`). */
export function createSeason(body: NewSeason): Promise<SeasonDto> {
  return sendJson<SeasonDto>('POST', '/seasons', body);
}

/**
 * `PATCH /seasons/{id}` (`stats:manage`, audited `seasons.update`). Errors: `400 invalid_args`,
 * `409 season_closed | invalid_transition | season_active` (`stats/service.rs:526`).
 */
export function updateSeason(id: number, patch: SeasonPatch): Promise<SeasonDto> {
  return sendJson<SeasonDto>('PATCH', `/seasons/${id}`, patch);
}
