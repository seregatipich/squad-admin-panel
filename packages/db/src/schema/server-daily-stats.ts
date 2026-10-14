import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { servers } from './servers.js';

/** Materialised per-server, per-UTC-day rollup backing the `/statistics` dashboard. */
export const serverDailyStats = pgTable(
  'server_daily_stats',
  {
    serverId: uuid('server_id')
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    day: date('day', { mode: 'string' }).notNull(),
    /** Time-weighted mean concurrent online players over the elapsed part of the day. */
    avgOnline: integer('avg_online').notNull().default(0),
    /** Exact maximum of concurrent online sessions, from an interval sweep. */
    peakOnline: integer('peak_online').notNull().default(0),
    /** Time-weighted mean concurrent players in the queue over the elapsed part of the day. */
    avgQueue: integer('avg_queue').notNull().default(0),
    onlineSeconds: bigint('online_seconds', { mode: 'number' }).notNull().default(0),
    matches: integer('matches').notNull().default(0),
    modes: jsonb('modes').notNull().default({}),
    maps: jsonb('maps').notNull().default({}),
    newPlayers: integer('new_players').notNull().default(0),
    chatMessages: integer('chat_messages').notNull().default(0),
    teamkills: integer('teamkills').notNull().default(0),
    punishments: integer('punishments').notNull().default(0),
    /**
     * Online players whose role grants a Squad permission other than `reserve` (a priority slot
     * alone — VIP, QueuePriority — is not an admin).
     */
    avgAdmins: integer('avg_admins').notNull().default(0),
    peakAdmins: integer('peak_admins').notNull().default(0),
    computedAt: timestamp('computed_at', { withTimezone: true, mode: 'date' })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.serverId, table.day] }),
    index('server_daily_stats_day_idx').on(table.day),
    check(
      'server_daily_stats_nonneg_chk',
      sql`avg_online >= 0 AND peak_online >= 0 AND avg_queue >= 0 AND online_seconds >= 0
        AND matches >= 0 AND new_players >= 0 AND chat_messages >= 0 AND teamkills >= 0
        AND punishments >= 0 AND avg_admins >= 0 AND peak_admins >= 0`,
    ),
  ],
);

export type ServerDailyStatsRow = typeof serverDailyStats.$inferSelect;
export type NewServerDailyStats = typeof serverDailyStats.$inferInsert;
