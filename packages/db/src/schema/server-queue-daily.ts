import { sql } from 'drizzle-orm';
import { bigint, check, date, integer, pgTable, primaryKey, uuid } from 'drizzle-orm/pg-core';
import { servers } from './servers.js';

/**
 * Per-server, per-UTC-day tally of the public queue Squad reports in `ShowServerInfo`
 * (`PublicQueue_I`). The full RCON poll adds one sample per poll; `recomputeServerDailyStats` reads
 * the day's mean from `queue_sum / sample_count` as `server_daily_stats.avg_queue`. The queue is not
 * observable per player (queued players are not in `ListPlayers`), so there is no per-player
 * counterpart and `player_daily_presence.queue_seconds` stays 0 (#273). Days before the table
 * existed have no row.
 */
export const serverQueueDaily = pgTable(
  'server_queue_daily',
  {
    serverId: uuid('server_id')
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    /** UTC day of the samples. */
    day: date('day', { mode: 'string' }).notNull(),
    /** Number of polls that reported a queue length on the day. */
    sampleCount: integer('sample_count').notNull().default(0),
    /** Sum of the reported queue lengths; the mean is `queue_sum / sample_count`. */
    queueSum: bigint('queue_sum', { mode: 'number' }).notNull().default(0),
    /** Largest reported queue length of the day. */
    queuePeak: integer('queue_peak').notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.serverId, table.day] }),
    check(
      'server_queue_daily_nonneg_chk',
      sql`sample_count >= 0 AND queue_sum >= 0 AND queue_peak >= 0`,
    ),
  ],
);

export type ServerQueueDailyRow = typeof serverQueueDaily.$inferSelect;
export type NewServerQueueDaily = typeof serverQueueDaily.$inferInsert;
