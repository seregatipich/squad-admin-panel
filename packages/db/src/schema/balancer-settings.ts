import { sql } from 'drizzle-orm';
import { boolean, check, integer, pgTable, smallint, timestamp, uuid } from 'drizzle-orm/pg-core';
import { players } from './players.js';

/**
 * balancer_settings: the singleton rules row for the team balancer review surface. One row, `id =
 * 1`, modelled on `economy_settings`.
 */
export const balancerSettings = pgTable(
  'balancer_settings',
  {
    id: smallint('id').primaryKey().default(1),
    enabled: boolean('enabled').notNull().default(false),
    winStreakThreshold: integer('win_streak_threshold').notNull().default(3),
    ticketDiffThreshold: integer('ticket_diff_threshold').notNull().default(150),
    oneSidedRoundsThreshold: integer('one_sided_rounds_threshold').notNull().default(2),
    quorum: integer('quorum').notNull().default(5),
    passThresholdPct: integer('pass_threshold_pct').notNull().default(60),
    requireModeratorVeto: boolean('require_moderator_veto').notNull().default(false),
    preferSquadGrouping: boolean('prefer_squad_grouping').notNull().default(true),
    playerLevelEnabled: boolean('player_level_enabled').notNull().default(false),
    updatedByPlayerId: uuid('updated_by_player_id').references(() => players.id, {
      onDelete: 'set null',
    }),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    check('balancer_settings_singleton', sql`${table.id} = 1`),
    check('balancer_settings_win_streak_threshold_check', sql`${table.winStreakThreshold} >= 1`),
    check('balancer_settings_ticket_diff_threshold_check', sql`${table.ticketDiffThreshold} >= 0`),
    check(
      'balancer_settings_one_sided_rounds_threshold_check',
      sql`${table.oneSidedRoundsThreshold} >= 1`,
    ),
    check('balancer_settings_quorum_check', sql`${table.quorum} >= 0`),
    check(
      'balancer_settings_pass_threshold_pct_check',
      sql`${table.passThresholdPct} >= 0 AND ${table.passThresholdPct} <= 100`,
    ),
  ],
);

export type BalancerSettingsRow = typeof balancerSettings.$inferSelect;
export type NewBalancerSettings = typeof balancerSettings.$inferInsert;
