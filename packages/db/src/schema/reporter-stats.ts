import { boolean, integer, pgTable, real, timestamp, uuid } from 'drizzle-orm/pg-core';
import { players } from './players.js';

/** Materialized per-reporter trust metrics. */
export const reporterStats = pgTable('reporter_stats', {
  playerId: uuid('player_id')
    .primaryKey()
    .notNull()
    .references(() => players.id, { onDelete: 'cascade' }),
  totalReports: integer('total_reports').notNull().default(0),
  resolvedReports: integer('resolved_reports').notNull().default(0),
  rejectedReports: integer('rejected_reports').notNull().default(0),
  confirmedReports: integer('confirmed_reports').notNull().default(0),
  accuracy: real('accuracy').notNull().default(0),
  trusted: boolean('trusted').notNull().default(false),
  spamFlaggedAt: timestamp('spam_flagged_at', { withTimezone: true, mode: 'date' }),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
});

export type ReporterStatsRow = typeof reporterStats.$inferSelect;
export type NewReporterStats = typeof reporterStats.$inferInsert;
