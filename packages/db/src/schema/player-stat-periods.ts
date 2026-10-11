import { sql } from 'drizzle-orm';
import {
  check,
  date,
  index,
  integer,
  numeric,
  pgTable,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { players } from './players.js';
import { servers } from './servers.js';

export const STAT_PERIOD_TYPES = ['day', 'week', 'month', 'season', 'alltime'] as const;
export type StatPeriodType = (typeof STAT_PERIOD_TYPES)[number];

export const playerStatPeriods = pgTable(
  'player_stat_periods',
  {
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id, { onDelete: 'cascade' }),
    serverId: uuid('server_id').references(() => servers.id, { onDelete: 'cascade' }),
    periodType: text('period_type').notNull(),
    periodStart: date('period_start', { mode: 'string' }).notNull(),
    onlineSeconds: integer('online_seconds').notNull().default(0),
    seedingSeconds: integer('seeding_seconds').notNull().default(0),
    kills: integer('kills').notNull().default(0),
    deaths: integer('deaths').notNull().default(0),
    teamkills: integer('teamkills').notNull().default(0),
    revives: integer('revives').notNull().default(0),
    kdRatio: numeric('kd_ratio', { mode: 'number' }).notNull().default(0),
    matchesPlayed: integer('matches_played').notNull().default(0),
    boostSeconds: integer('boost_seconds').notNull().default(0),
    bonusPoints: numeric('bonus_points', { mode: 'number' }).notNull().default(0),
  },
  (table) => ({
    identity: unique('player_stat_periods_identity')
      .on(table.playerId, table.serverId, table.periodType, table.periodStart)
      .nullsNotDistinct(),
    // One board-ordering index per leaderboard metric. The trailing `player_id`
    // is the leaderboard tie-break, so `ORDER BY server_id, <metric> DESC,
    // player_id LIMIT n` (the page query in routes/leaderboards.ts) is an index
    // walk with no sort, forward for `desc` and backward for `asc`.
    onlineIdx: index('player_stat_periods_online_idx').on(
      table.periodType,
      table.periodStart,
      table.serverId,
      table.onlineSeconds.desc(),
      table.playerId,
    ),
    seedingIdx: index('player_stat_periods_seeding_idx').on(
      table.periodType,
      table.periodStart,
      table.serverId,
      table.seedingSeconds.desc(),
      table.playerId,
    ),
    killsIdx: index('player_stat_periods_kills_idx').on(
      table.periodType,
      table.periodStart,
      table.serverId,
      table.kills.desc(),
      table.playerId,
    ),
    deathsIdx: index('player_stat_periods_deaths_idx').on(
      table.periodType,
      table.periodStart,
      table.serverId,
      table.deaths.desc(),
      table.playerId,
    ),
    teamkillsIdx: index('player_stat_periods_teamkills_idx').on(
      table.periodType,
      table.periodStart,
      table.serverId,
      table.teamkills.desc(),
      table.playerId,
    ),
    revivesIdx: index('player_stat_periods_revives_idx').on(
      table.periodType,
      table.periodStart,
      table.serverId,
      table.revives.desc(),
      table.playerId,
    ),
    kdIdx: index('player_stat_periods_kd_idx').on(
      table.periodType,
      table.periodStart,
      table.serverId,
      table.kdRatio.desc(),
      table.playerId,
    ),
    matchesIdx: index('player_stat_periods_matches_idx').on(
      table.periodType,
      table.periodStart,
      table.serverId,
      table.matchesPlayed.desc(),
      table.playerId,
    ),
    boostIdx: index('player_stat_periods_boost_idx').on(
      table.periodType,
      table.periodStart,
      table.serverId,
      table.boostSeconds.desc(),
      table.playerId,
    ),
    bonusIdx: index('player_stat_periods_bonus_idx').on(
      table.periodType,
      table.periodStart,
      table.serverId,
      table.bonusPoints.desc(),
      table.playerId,
    ),
    playerIdx: index('player_stat_periods_player_idx').on(
      table.playerId,
      table.periodType,
      table.periodStart.desc(),
    ),
    periodTypeChk: check(
      'player_stat_periods_period_type_chk',
      sql`period_type IN ('day','week','month','season','alltime')`,
    ),
    metricsChk: check(
      'player_stat_periods_metrics_chk',
      sql`online_seconds >= 0 AND seeding_seconds >= 0 AND kills >= 0 AND deaths >= 0 AND teamkills >= 0 AND revives >= 0 AND matches_played >= 0 AND kd_ratio >= 0`,
    ),
    economyChk: check(
      'player_stat_periods_economy_chk',
      sql`boost_seconds >= 0 AND bonus_points >= 0`,
    ),
  }),
);

export type PlayerStatPeriodRow = typeof playerStatPeriods.$inferSelect;
export type NewPlayerStatPeriod = typeof playerStatPeriods.$inferInsert;
