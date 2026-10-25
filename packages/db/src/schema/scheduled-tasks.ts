import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { players } from './players.js';
import { servers } from './servers.js';

/**
 * Values `scheduled_tasks_task_type_check` admits. Only `restart` is created, listed or executed;
 * `broadcast` was removed in #253 and stays here, like its params and `rotation_index`, so the
 * previous release can still read the table. Release 2 (#254) deletes the rows and narrows the
 * check.
 */
export const SCHEDULED_TASK_TYPES = ['restart', 'broadcast'] as const;
export type ScheduledTaskType = (typeof SCHEDULED_TASK_TYPES)[number];

/** Outcome of a single scheduled-task execution attempt. */
export const SCHEDULED_TASK_RUN_STATUSES = ['executed', 'skipped_depot_update', 'failed'] as const;
export type ScheduledTaskRunStatus = (typeof SCHEDULED_TASK_RUN_STATUSES)[number];

/**
 * Structured parameters carried by a task. A `restart` carries none (`{}`); the fields below
 * belong to the removed `broadcast` type (#253) and are read by nothing.
 */
export interface ScheduledTaskParams {
  /** Broadcast text for a single-message `broadcast` (legacy/one-message form). */
  message?: string;
  /** Ordered rotation of broadcast texts. */
  messages?: string[];
  /** Optional MSG-1 template ids the rotation `messages` were substituted from. */
  templateIds?: string[];
}

/**
 * scheduled_tasks: server restarts run on a schedule by `worker-scheduler`
 * (`apps/workers/src/scheduler/scheduled-task-tick.ts`) and managed via
 * `/api/v1/servers/:id/scheduled-tasks`.
 */
export const scheduledTasks = pgTable(
  'scheduled_tasks',
  {
    id: uuid('id').primaryKey().notNull().defaultRandom(),
    serverId: uuid('server_id')
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    taskType: text('task_type').$type<ScheduledTaskType>().notNull(),
    params: jsonb('params').$type<ScheduledTaskParams>().notNull().default({}),
    /** One-off execution instant. Null when the task is purely recurring. */
    scheduledAt: timestamp('scheduled_at', { withTimezone: true, mode: 'date' }),
    /** 5-field cron expression (minute hour day-of-month month day-of-week), UTC. Null = one-off. */
    recurrence: text('recurrence'),
    enabled: boolean('enabled').notNull().default(true),
    /**
     * Rotation cursor of the removed multi-message `broadcast` tasks (#253): no longer read or
     * written; always 0 for `restart`. Kept declared until release 2 (#254) drops it.
     */
    rotationIndex: integer('rotation_index').notNull().default(0),
    createdBy: uuid('created_by').references(() => players.id, { onDelete: 'set null' }),
    lastExecutedAt: timestamp('last_executed_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    index('scheduled_tasks_server_scheduled_idx').on(table.serverId, table.scheduledAt),
    check('scheduled_tasks_task_type_check', sql`task_type IN ('restart','broadcast')`),
    check(
      'scheduled_tasks_schedule_check',
      sql`scheduled_at IS NOT NULL OR recurrence IS NOT NULL`,
    ),
  ],
);

export type ScheduledTaskRow = typeof scheduledTasks.$inferSelect;
export type NewScheduledTask = typeof scheduledTasks.$inferInsert;

/** scheduled_task_runs: append-only execution history for `scheduled_tasks`. */
export const scheduledTaskRuns = pgTable(
  'scheduled_task_runs',
  {
    id: uuid('id').primaryKey().notNull().defaultRandom(),
    taskId: uuid('task_id')
      .notNull()
      .references(() => scheduledTasks.id, { onDelete: 'cascade' }),
    executedAt: timestamp('executed_at', { withTimezone: true, mode: 'date' })
      .defaultNow()
      .notNull(),
    status: text('status').$type<ScheduledTaskRunStatus>().notNull(),
    detail: jsonb('detail').$type<Record<string, unknown>>(),
  },
  (table) => [
    index('scheduled_task_runs_task_executed_idx').on(table.taskId, table.executedAt),
    // Retention prune by age (worker-event-partition, migration 0151).
    index('scheduled_task_runs_executed_at_idx').on(table.executedAt),
    check(
      'scheduled_task_runs_status_check',
      sql`status IN ('executed','skipped_depot_update','failed')`,
    ),
  ],
);

export type ScheduledTaskRunRow = typeof scheduledTaskRuns.$inferSelect;
export type NewScheduledTaskRun = typeof scheduledTaskRuns.$inferInsert;
