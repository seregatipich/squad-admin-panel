import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { players } from './players.js';
import { servers } from './servers.js';

/**
 * seed_schedule (SEED-3, #142): planned seed-layer starts for a server — a
 * one-off `starts_at` or a recurring 5-field cron expression (`recurrence`,
 * UTC).
 *
 * Retained for rollback compatibility only: the API routes that managed these
 * rows and the `@squad/worker-scheduler` tick that executed them were removed,
 * so nothing reads or writes the table any more.
 */
export const seedSchedule = pgTable(
  'seed_schedule',
  {
    id: uuid('id').primaryKey().notNull().defaultRandom(),
    serverId: uuid('server_id')
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    startsAt: timestamp('starts_at', { withTimezone: true, mode: 'date' }).notNull(),
    seedLayer: text('seed_layer').notNull(),
    broadcastText: text('broadcast_text'),
    /** Minutes before starts_at when SEED-4 should notify subscribers. */
    notifyMinutesBefore: integer('notify_minutes_before').notNull().default(0),
    /** 5-field cron expression (minute hour day-of-month month day-of-week), UTC. Null = one-off. */
    recurrence: text('recurrence'),
    createdBy: uuid('created_by').references(() => players.id, { onDelete: 'set null' }),
    enabled: boolean('enabled').notNull().default(true),
    lastExecutedAt: timestamp('last_executed_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    index('seed_schedule_server_starts_idx').on(table.serverId, table.startsAt),
    /** Matches the scheduler's read of entries it can still execute. */
    index('seed_schedule_active_idx')
      .on(table.startsAt)
      .where(sql`enabled AND (recurrence IS NOT NULL OR last_executed_at IS NULL)`),
    check('seed_schedule_notify_minutes_chk', sql`${table.notifyMinutesBefore} BETWEEN 0 AND 1440`),
  ],
);

export type SeedScheduleRow = typeof seedSchedule.$inferSelect;
export type NewSeedSchedule = typeof seedSchedule.$inferInsert;
