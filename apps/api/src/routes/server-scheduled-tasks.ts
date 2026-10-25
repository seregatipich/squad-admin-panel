import { scheduledTaskRuns, scheduledTasks, servers } from '@squad/db/schema';
import { isValidCron5 } from '@squad/shared-types';
import { and, desc, eq, gte, isNull, lte } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requestUser } from '../lib/request-user.js';
import { rescheduledCursor } from '../lib/schedule-cursor.js';

const serverIdParams = z.object({ id: z.guid() });
const taskParams = z.object({ id: z.guid(), taskId: z.guid() });

const historyQuery = z.object({
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

/**
 * How far in the past a one-off `scheduled_at` may be before it is refused
 * with `schedule_in_past`: absorbs clock skew and the time a form spends open,
 * while a genuinely past instant (which the scheduler would run at the next
 * tick, as if the operator had asked for "now") is rejected.
 */
const PAST_SCHEDULE_TOLERANCE_MS = 60_000;

/** True when a one-off instant is already past (beyond the skew tolerance). */
function isInPast(scheduledAt: string): boolean {
  return new Date(scheduledAt).getTime() < Date.now() - PAST_SCHEDULE_TOLERANCE_MS;
}

/**
 * The only task type the panel schedules. In-game broadcasts are not panel automation (#253) and
 * map rotation is edited only as `LayerRotation.cfg` (#206), so the `broadcast` rows the
 * `scheduled_tasks` check constraint still admits are neither accepted, listed nor executed.
 */
const PANEL_TASK_TYPE = 'restart';

/** Rows of the task type the panel schedules; see {@link PANEL_TASK_TYPE}. */
const panelTaskTypeFilter = eq(scheduledTasks.taskType, PANEL_TASK_TYPE);

const createBody = z.object({
  name: z.string().min(1).max(128),
  task_type: z.literal(PANEL_TASK_TYPE),
  scheduled_at: z.iso.datetime().nullable().optional(),
  recurrence: z.string().min(1).max(64).nullable().optional(),
  enabled: z.boolean().optional(),
});

const updateBody = z
  .object({
    name: z.string().min(1).max(128).optional(),
    scheduled_at: z.iso.datetime().nullable().optional(),
    recurrence: z.string().min(1).max(64).nullable().optional(),
    enabled: z.boolean().optional(),
  })
  .refine((body) => Object.keys(body).length > 0, {
    message: 'at least one field is required',
  });

interface ScheduledTaskOut {
  id: string;
  server_id: string;
  name: string;
  task_type: typeof PANEL_TASK_TYPE;
  scheduled_at: string | null;
  recurrence: string | null;
  enabled: boolean;
  created_by: string | null;
  last_executed_at: string | null;
  created_at: string;
  updated_at: string;
}

type TaskRow = typeof scheduledTasks.$inferSelect;

function serialize(row: TaskRow): ScheduledTaskOut {
  return {
    id: row.id,
    server_id: row.serverId,
    name: row.name,
    task_type: PANEL_TASK_TYPE,
    scheduled_at: row.scheduledAt?.toISOString() ?? null,
    recurrence: row.recurrence,
    enabled: row.enabled,
    created_by: row.createdBy,
    last_executed_at: row.lastExecutedAt?.toISOString() ?? null,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

/**
 * CRUD plus a read-only execution history for scheduled server restarts
 * (`scheduled_tasks`), run on a one-off `scheduled_at` instant or a recurring
 * 5-field cron `recurrence`. Execution is performed out-of-band by
 * `worker-scheduler`'s `runScheduledTaskTick`
 * (`apps/workers/src/scheduler/scheduled-task-tick.ts`), not by this route,
 * which only manages task definitions and surfaces their run history.
 *
 * Reads need `server:view`; the list response reports `capabilities.restart`
 * so the web can hide actions the caller may not take. Mutations need
 * `server:restart`, the same permission as `POST /api/v1/servers/:id/restart`.
 * Leftover `broadcast` rows are invisible: lists and history skip them and
 * PATCH/DELETE answer 404.
 */
const serverScheduledTasksRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  async function loadServer(id: string) {
    return app.db.query.servers.findFirst({
      where: and(eq(servers.id, id), isNull(servers.deletedAt)),
    });
  }

  async function loadTask(serverId: string, taskId: string) {
    return app.db.query.scheduledTasks.findFirst({
      where: and(
        eq(scheduledTasks.id, taskId),
        eq(scheduledTasks.serverId, serverId),
        panelTaskTypeFilter,
      ),
    });
  }

  fast.get(
    '/api/v1/servers/:id/scheduled-tasks',
    { config: { permissions: ['server:view'], audit: false }, schema: { params: serverIdParams } },
    async (req, reply) => {
      const server = await loadServer(req.params.id);
      if (!server) return reply.code(404).send({ error: 'not_found' });

      const rows = await app.db
        .select()
        .from(scheduledTasks)
        .where(and(eq(scheduledTasks.serverId, req.params.id), panelTaskTypeFilter))
        .orderBy(desc(scheduledTasks.createdAt));

      return {
        tasks: rows.map(serialize),
        capabilities: {
          restart: requestUser(req).permissions.permissions.has('server:restart'),
        },
      };
    },
  );

  fast.get(
    '/api/v1/servers/:id/scheduled-tasks/history',
    {
      config: { permissions: ['server:view'], audit: false },
      schema: { params: serverIdParams, querystring: historyQuery },
    },
    async (req, reply) => {
      const server = await loadServer(req.params.id);
      if (!server) return reply.code(404).send({ error: 'not_found' });

      const from = req.query.from ? new Date(req.query.from) : null;
      const to = req.query.to ? new Date(req.query.to) : null;
      const rows = await app.db
        .select({
          id: scheduledTaskRuns.id,
          taskId: scheduledTaskRuns.taskId,
          taskName: scheduledTasks.name,
          executedAt: scheduledTaskRuns.executedAt,
          status: scheduledTaskRuns.status,
          detail: scheduledTaskRuns.detail,
        })
        .from(scheduledTaskRuns)
        .innerJoin(scheduledTasks, eq(scheduledTasks.id, scheduledTaskRuns.taskId))
        .where(
          and(
            eq(scheduledTasks.serverId, req.params.id),
            panelTaskTypeFilter,
            ...(from ? [gte(scheduledTaskRuns.executedAt, from)] : []),
            ...(to ? [lte(scheduledTaskRuns.executedAt, to)] : []),
          ),
        )
        .orderBy(desc(scheduledTaskRuns.executedAt))
        .limit(req.query.limit ?? 100);

      return {
        runs: rows.map((row) => ({
          id: row.id,
          task_id: row.taskId,
          task_name: row.taskName,
          task_type: PANEL_TASK_TYPE,
          executed_at: row.executedAt.toISOString(),
          status: row.status,
          detail: row.detail ?? {},
        })),
      };
    },
  );

  fast.post(
    '/api/v1/servers/:id/scheduled-tasks',
    {
      config: {
        permissions: ['server:restart'],
        audit: { action: 'server.scheduled_task.create', resource: 'scheduled_task' },
      },
      schema: { params: serverIdParams, body: createBody },
    },
    async (req, reply) => {
      const server = await loadServer(req.params.id);
      if (!server) return reply.code(404).send({ error: 'not_found' });

      const scheduledAt = req.body.scheduled_at ?? null;
      const recurrence = req.body.recurrence ?? null;
      if (scheduledAt === null && recurrence === null) {
        return reply.code(400).send({ error: 'missing_schedule' });
      }
      if (scheduledAt !== null && recurrence === null && isInPast(scheduledAt)) {
        return reply.code(400).send({ error: 'schedule_in_past' });
      }
      if (recurrence !== null && !isValidCron5(recurrence)) {
        return reply.code(400).send({ error: 'invalid_recurrence', recurrence });
      }

      const [inserted] = await app.db
        .insert(scheduledTasks)
        .values({
          serverId: req.params.id,
          name: req.body.name,
          taskType: PANEL_TASK_TYPE,
          params: {},
          scheduledAt: scheduledAt ? new Date(scheduledAt) : null,
          recurrence,
          enabled: req.body.enabled ?? true,
          createdBy: requestUser(req).playerId,
        })
        .returning();
      if (!inserted) throw new Error('scheduled_tasks insert returned no row');

      req.auditSnapshots = {
        targetId: inserted.id,
        after: serialize(inserted),
        context: { server_id: inserted.serverId },
      };

      reply.code(201);
      return serialize(inserted);
    },
  );

  fast.patch(
    '/api/v1/servers/:id/scheduled-tasks/:taskId',
    {
      config: {
        permissions: ['server:restart'],
        audit: { action: 'server.scheduled_task.update', resource: 'scheduled_task' },
      },
      schema: { params: taskParams, body: updateBody },
    },
    async (req, reply) => {
      const server = await loadServer(req.params.id);
      if (!server) return reply.code(404).send({ error: 'not_found' });

      const existing = await loadTask(req.params.id, req.params.taskId);
      if (!existing) return reply.code(404).send({ error: 'not_found' });

      const nextScheduledAt =
        req.body.scheduled_at !== undefined
          ? req.body.scheduled_at
          : (existing.scheduledAt?.toISOString() ?? null);
      const nextRecurrence =
        req.body.recurrence !== undefined ? req.body.recurrence : existing.recurrence;
      if (nextScheduledAt === null && nextRecurrence === null) {
        return reply.code(400).send({ error: 'missing_schedule' });
      }
      if (req.body.scheduled_at && nextRecurrence === null && isInPast(req.body.scheduled_at)) {
        return reply.code(400).send({ error: 'schedule_in_past' });
      }
      if (
        req.body.recurrence !== undefined &&
        req.body.recurrence !== null &&
        !isValidCron5(req.body.recurrence)
      ) {
        return reply
          .code(400)
          .send({ error: 'invalid_recurrence', recurrence: req.body.recurrence });
      }

      const updateSet: Partial<typeof scheduledTasks.$inferInsert> = { updatedAt: new Date() };
      if (req.body.name !== undefined) updateSet.name = req.body.name;
      if (req.body.scheduled_at !== undefined) {
        updateSet.scheduledAt = req.body.scheduled_at ? new Date(req.body.scheduled_at) : null;
      }
      if (req.body.recurrence !== undefined) updateSet.recurrence = req.body.recurrence;
      if (req.body.enabled !== undefined) updateSet.enabled = req.body.enabled;
      const cursor = rescheduledCursor({
        scheduleChanged:
          (nextScheduledAt === null ? null : new Date(nextScheduledAt).getTime()) !==
            (existing.scheduledAt?.getTime() ?? null) || nextRecurrence !== existing.recurrence,
        reenabled: req.body.enabled === true && !existing.enabled,
        recurring: nextRecurrence !== null,
        now: new Date(),
      });
      if (cursor !== undefined) updateSet.lastExecutedAt = cursor;

      const [row] = await app.db
        .update(scheduledTasks)
        .set(updateSet)
        .where(eq(scheduledTasks.id, req.params.taskId))
        .returning();
      if (!row) throw new Error('scheduled_tasks update returned no row');

      req.auditSnapshots = {
        targetId: row.id,
        before: serialize(existing),
        after: serialize(row),
        context: { server_id: req.params.id },
      };

      return serialize(row);
    },
  );

  fast.delete(
    '/api/v1/servers/:id/scheduled-tasks/:taskId',
    {
      config: {
        permissions: ['server:restart'],
        audit: { action: 'server.scheduled_task.delete', resource: 'scheduled_task' },
      },
      schema: { params: taskParams },
    },
    async (req, reply) => {
      const server = await loadServer(req.params.id);
      if (!server) return reply.code(404).send({ error: 'not_found' });

      const existing = await loadTask(req.params.id, req.params.taskId);
      if (!existing) return reply.code(404).send({ error: 'not_found' });

      await app.db.delete(scheduledTasks).where(eq(scheduledTasks.id, req.params.taskId));

      req.auditSnapshots = {
        targetId: existing.id,
        before: serialize(existing),
        context: { server_id: req.params.id },
      };

      return { deleted: true, id: existing.id };
    },
  );
};

export default serverScheduledTasksRoutes;
