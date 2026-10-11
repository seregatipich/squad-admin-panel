import {
  layers,
  SCHEDULED_TASK_TYPES,
  type ScheduledTaskParams,
  type ScheduledTaskType,
  scheduledTaskRuns,
  scheduledTasks,
  servers,
} from '@squad/db/schema';
import { isValidCron5, minCron5IntervalMinutes } from '@squad/shared-types';
import { and, desc, eq, gte, inArray, isNull, lte } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { panelGuard } from '../lib/panel-guard.js';
import { rescheduledCursor } from '../lib/schedule-cursor.js';

const serverIdParams = z.object({ id: z.guid() });
const taskParams = z.object({ id: z.guid(), taskId: z.guid() });

const historyQuery = z.object({
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

/** Anti-spam floor for recurring broadcasts (MSG-4, #187): minimum minutes between fires. */
const MIN_BROADCAST_INTERVAL_MINUTES = 5;
/** AdminBroadcast caps at 300 chars; a rotation carries up to 10 messages. */
const BROADCAST_MESSAGE_MAX = 300;
const MAX_ROTATION_MESSAGES = 10;
const MAX_FANOUT_SERVERS = 50;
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

const taskTypeSchema = z.enum(SCHEDULED_TASK_TYPES);
const paramsSchema = z.object({
  layer: z.string().min(1).max(128).optional(),
  message: z.string().min(1).max(512).optional(),
  messages: z
    .array(z.string().trim().min(1).max(BROADCAST_MESSAGE_MAX))
    .min(1)
    .max(MAX_ROTATION_MESSAGES)
    .optional(),
  template_ids: z.array(z.guid()).max(MAX_ROTATION_MESSAGES).optional(),
});
type ParamsInput = z.infer<typeof paramsSchema>;

const createBody = z.object({
  name: z.string().min(1).max(128),
  task_type: taskTypeSchema,
  params: paramsSchema.optional(),
  scheduled_at: z.iso.datetime().nullable().optional(),
  recurrence: z.string().min(1).max(64).nullable().optional(),
  enabled: z.boolean().optional(),
  /** Additional target servers for a broadcast fan-out; the path server is always included. */
  server_ids: z.array(z.guid()).max(MAX_FANOUT_SERVERS).optional(),
});

const updateBody = z
  .object({
    name: z.string().min(1).max(128).optional(),
    params: paramsSchema.optional(),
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
  task_type: ScheduledTaskType;
  params: ScheduledTaskParams;
  scheduled_at: string | null;
  recurrence: string | null;
  enabled: boolean;
  rotation_index: number;
  created_by: string | null;
  last_executed_at: string | null;
  created_at: string;
  updated_at: string;
}

function serialize(row: typeof scheduledTasks.$inferSelect): ScheduledTaskOut {
  return {
    id: row.id,
    server_id: row.serverId,
    name: row.name,
    task_type: row.taskType,
    params: row.params ?? {},
    scheduled_at: row.scheduledAt?.toISOString() ?? null,
    recurrence: row.recurrence,
    enabled: row.enabled,
    rotation_index: row.rotationIndex,
    created_by: row.createdBy,
    last_executed_at: row.lastExecutedAt?.toISOString() ?? null,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

/**
 * Enforces the permission a given `task_type` requires: `restart` reuses the
 * SRV-3 `server:restart` panel permission (the same guard as
 * `POST /api/v1/servers/:id/restart`); `set_next_layer`/`change_layer` reuse
 * the `changemap` squad permission (as the rotation editors do); `broadcast`
 * reuses the `chat` squad permission (as the messaging route does) AND, per
 * MSG-4 (#187), additionally requires the `role:edit` panel permission — the
 * `can_edit_roles` gate the issue mandates for scheduled-rule authorship. The
 * `chat` check runs first so a chat-less caller still gets the unchanged
 * `required_squad_permission: 'chat'` payload.
 */
function taskTypeGuard(
  req: FastifyRequest,
  reply: FastifyReply,
  taskType: ScheduledTaskType,
): { error: string; required_permission?: string; required_squad_permission?: string } | null {
  if (!req.user) {
    reply.code(401);
    return { error: 'unauthenticated' };
  }
  if (taskType === 'restart') {
    if (!req.user.permissions.permissions.has('server:restart')) {
      reply.code(403);
      return { error: 'forbidden', required_permission: 'server:restart' };
    }
    return null;
  }
  const squadPermission = taskType === 'broadcast' ? 'chat' : 'changemap';
  if (!req.user.permissions.squadPermissions.has(squadPermission)) {
    reply.code(403);
    return { error: 'forbidden', required_squad_permission: squadPermission };
  }
  if (taskType === 'broadcast' && !req.user.permissions.permissions.has('role:edit')) {
    reply.code(403);
    return { error: 'forbidden', required_permission: 'role:edit' };
  }
  return null;
}

/**
 * AUTO-2 (#73): CRUD plus a read-only execution history for the general
 * `scheduled_tasks` table — server actions (restart, `set_next_layer` /
 * `change_layer`, broadcast) run on a one-off `scheduled_at` instant or a
 * recurring 5-field cron `recurrence`. Execution is performed out-of-band by
 * `@squad/worker-scheduler`'s `runScheduledTaskTick`
 * (`apps/workers/scheduler/src/scheduled-task-tick.ts`), not by this route,
 * which only manages task definitions and surfaces their run history.
 *
 * Reads are gated on `panel_access`; the list response reports per-type
 * `capabilities` so the web can hide actions the caller may not schedule.
 * Mutations are gated per `task_type` — see {@link taskTypeGuard}.
 */
const serverScheduledTasksRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  async function loadServer(id: string) {
    return app.db.query.servers.findFirst({
      where: and(eq(servers.id, id), isNull(servers.deletedAt)),
    });
  }

  /** True when `name` is a layer in the catalog. */
  async function isKnownLayer(name: string): Promise<boolean> {
    const rows = await app.db
      .select({ name: layers.name })
      .from(layers)
      .where(inArray(layers.name, [name]));
    return rows.length > 0;
  }

  /**
   * Validates + normalizes `params` for the given task type. Returns the
   * params to store, or an `{ error }` when a required value is missing/unknown.
   *
   * For `broadcast` (MSG-4, #187) either `message` (single) or `messages`
   * (rotation) must be present. A one-entry `messages` normalises to the legacy
   * single-`message` shape; two or more entries store `{ messages, templateIds? }`.
   */
  async function resolveParams(
    taskType: ScheduledTaskType,
    params: ParamsInput | undefined,
  ): Promise<{ value: ScheduledTaskParams } | { error: 'invalid_params' | 'unknown_layer' }> {
    switch (taskType) {
      case 'restart':
        return { value: {} };
      case 'set_next_layer':
      case 'change_layer': {
        const layer = params?.layer;
        if (!layer) return { error: 'invalid_params' };
        if (!(await isKnownLayer(layer))) return { error: 'unknown_layer' };
        return { value: { layer } };
      }
      case 'broadcast': {
        const messages = params?.messages;
        if (messages && messages.length > 0) {
          if (messages.length === 1) return { value: { message: messages[0] } };
          const value: ScheduledTaskParams = { messages };
          if (params?.template_ids && params.template_ids.length > 0) {
            value.templateIds = params.template_ids;
          }
          return { value };
        }
        const message = params?.message;
        if (!message) return { error: 'invalid_params' };
        return { value: { message } };
      }
    }
  }

  fast.get(
    '/api/v1/servers/:id/scheduled-tasks',
    { config: { permissions: ['server:view'], audit: false }, schema: { params: serverIdParams } },
    async (req, reply) => {
      const denied = panelGuard(req, reply);
      if (denied) return denied;

      const server = await loadServer(req.params.id);
      if (!server) {
        reply.code(404);
        return { error: 'not_found' };
      }

      const rows = await app.db
        .select()
        .from(scheduledTasks)
        .where(eq(scheduledTasks.serverId, req.params.id))
        .orderBy(desc(scheduledTasks.createdAt));

      const panelPermissions = req.user?.permissions.permissions;
      const squadPermissions = req.user?.permissions.squadPermissions;
      return {
        tasks: rows.map(serialize),
        capabilities: {
          restart: panelPermissions?.has('server:restart') ?? false,
          set_next_layer: squadPermissions?.has('changemap') ?? false,
          change_layer: squadPermissions?.has('changemap') ?? false,
          // #315: taskTypeGuard requires both the 'chat' squad permission and
          // the 'role:edit' panel permission for broadcast (MSG-4, #187);
          // capabilities must match or a caller with 'chat' but not
          // 'role:edit' sees the create form and only then gets a 403.
          broadcast:
            (squadPermissions?.has('chat') ?? false) &&
            (panelPermissions?.has('role:edit') ?? false),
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
      const denied = panelGuard(req, reply);
      if (denied) return denied;

      const server = await loadServer(req.params.id);
      if (!server) {
        reply.code(404);
        return { error: 'not_found' };
      }

      const from = req.query.from ? new Date(req.query.from) : null;
      const to = req.query.to ? new Date(req.query.to) : null;
      const rows = await app.db
        .select({
          id: scheduledTaskRuns.id,
          taskId: scheduledTaskRuns.taskId,
          taskName: scheduledTasks.name,
          taskType: scheduledTasks.taskType,
          executedAt: scheduledTaskRuns.executedAt,
          status: scheduledTaskRuns.status,
          detail: scheduledTaskRuns.detail,
        })
        .from(scheduledTaskRuns)
        .innerJoin(scheduledTasks, eq(scheduledTasks.id, scheduledTaskRuns.taskId))
        .where(
          and(
            eq(scheduledTasks.serverId, req.params.id),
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
          task_type: row.taskType,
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
      config: { audit: { action: 'server.scheduled_task.create', resource: 'scheduled_task' } },
      schema: { params: serverIdParams, body: createBody },
    },
    async (req, reply) => {
      const denied = taskTypeGuard(req, reply, req.body.task_type);
      if (denied) return denied;

      const server = await loadServer(req.params.id);
      if (!server) {
        reply.code(404);
        return { error: 'not_found' };
      }

      const scheduledAt = req.body.scheduled_at ?? null;
      const recurrence = req.body.recurrence ?? null;
      if (scheduledAt === null && recurrence === null) {
        reply.code(400);
        return { error: 'missing_schedule' };
      }
      if (scheduledAt !== null && recurrence === null && isInPast(scheduledAt)) {
        reply.code(400);
        return { error: 'schedule_in_past' };
      }
      if (recurrence !== null && !isValidCron5(recurrence)) {
        reply.code(400);
        return { error: 'invalid_recurrence', recurrence };
      }
      if (
        req.body.task_type === 'broadcast' &&
        recurrence !== null &&
        minCron5IntervalMinutes(recurrence) < MIN_BROADCAST_INTERVAL_MINUTES
      ) {
        reply.code(400);
        return {
          error: 'interval_too_short',
          min_interval_minutes: MIN_BROADCAST_INTERVAL_MINUTES,
        };
      }
      const resolvedParams = await resolveParams(req.body.task_type, req.body.params);
      if ('error' in resolvedParams) {
        reply.code(400);
        return { error: resolvedParams.error };
      }

      // #317: server_ids is documented as "additional target servers for a
      // broadcast fan-out" — reject it for every other task_type instead of
      // silently letting one POST create e.g. a restart or change_layer on
      // up to MAX_FANOUT_SERVERS servers at once, undocumented.
      if (req.body.task_type !== 'broadcast' && (req.body.server_ids?.length ?? 0) > 0) {
        reply.code(400);
        return { error: 'server_ids_only_for_broadcast' };
      }

      // MSG-4 (#187): fan-out — create one row per unique target server (the
      // path server is always included). Every target must exist and not be
      // soft-deleted; all rows are inserted in one transaction so a bad id
      // rolls the whole batch back.
      const targetIds = [...new Set([req.params.id, ...(req.body.server_ids ?? [])])];
      const extraTargetIds = targetIds.filter((id) => id !== req.params.id);
      if (extraTargetIds.length > 0) {
        // #317: this used to be up to MAX_FANOUT_SERVERS sequential
        // findFirst() round trips; one inArray query resolves them all.
        const foundRows = await app.db
          .select({ id: servers.id })
          .from(servers)
          .where(and(inArray(servers.id, extraTargetIds), isNull(servers.deletedAt)));
        const foundIds = new Set(foundRows.map((row) => row.id));
        const missing = extraTargetIds.find((id) => !foundIds.has(id));
        if (missing) {
          reply.code(404);
          return { error: 'not_found', server_id: missing };
        }
      }

      const insertedRows = await app.db.transaction(async (tx) => {
        const created: (typeof scheduledTasks.$inferSelect)[] = [];
        for (const targetId of targetIds) {
          const [inserted] = await tx
            .insert(scheduledTasks)
            .values({
              serverId: targetId,
              name: req.body.name,
              taskType: req.body.task_type,
              params: resolvedParams.value,
              scheduledAt: scheduledAt ? new Date(scheduledAt) : null,
              recurrence,
              enabled: req.body.enabled ?? true,
              createdBy: req.user?.playerId ?? null,
            })
            .returning();
          if (!inserted) throw new Error('scheduled_tasks insert returned no row');
          created.push(inserted);
        }
        return created;
      });

      const primary = insertedRows[0];
      if (!primary) throw new Error('scheduled_tasks insert returned no row');

      // A fan-out creates one task per target server; the request is audited
      // once, naming the primary task and listing the others in its context.
      req.auditSnapshots = {
        targetId: primary.id,
        after: serialize(primary),
        context: {
          server_id: primary.serverId,
          also_created: insertedRows.slice(1).map((r) => ({ id: r.id, server_id: r.serverId })),
        },
      };

      reply.code(201);
      return {
        ...serialize(primary),
        also_created: insertedRows.slice(1).map((r) => ({ id: r.id, server_id: r.serverId })),
      };
    },
  );

  fast.patch(
    '/api/v1/servers/:id/scheduled-tasks/:taskId',
    {
      config: { audit: { action: 'server.scheduled_task.update', resource: 'scheduled_task' } },
      schema: { params: taskParams, body: updateBody },
    },
    async (req, reply) => {
      const server = await loadServer(req.params.id);
      if (!server) {
        reply.code(404);
        return { error: 'not_found' };
      }

      const existing = await app.db.query.scheduledTasks.findFirst({
        where: and(
          eq(scheduledTasks.id, req.params.taskId),
          eq(scheduledTasks.serverId, req.params.id),
        ),
      });
      if (!existing) {
        reply.code(404);
        return { error: 'not_found' };
      }

      const denied = taskTypeGuard(req, reply, existing.taskType);
      if (denied) return denied;

      const nextScheduledAt =
        req.body.scheduled_at !== undefined
          ? req.body.scheduled_at
          : (existing.scheduledAt?.toISOString() ?? null);
      const nextRecurrence =
        req.body.recurrence !== undefined ? req.body.recurrence : existing.recurrence;
      if (nextScheduledAt === null && nextRecurrence === null) {
        reply.code(400);
        return { error: 'missing_schedule' };
      }
      if (req.body.scheduled_at && nextRecurrence === null && isInPast(req.body.scheduled_at)) {
        reply.code(400);
        return { error: 'schedule_in_past' };
      }
      if (
        req.body.recurrence !== undefined &&
        req.body.recurrence !== null &&
        !isValidCron5(req.body.recurrence)
      ) {
        reply.code(400);
        return { error: 'invalid_recurrence', recurrence: req.body.recurrence };
      }
      if (
        existing.taskType === 'broadcast' &&
        nextRecurrence !== null &&
        isValidCron5(nextRecurrence) &&
        minCron5IntervalMinutes(nextRecurrence) < MIN_BROADCAST_INTERVAL_MINUTES
      ) {
        reply.code(400);
        return {
          error: 'interval_too_short',
          min_interval_minutes: MIN_BROADCAST_INTERVAL_MINUTES,
        };
      }

      const updateSet: Partial<typeof scheduledTasks.$inferInsert> = { updatedAt: new Date() };
      if (req.body.name !== undefined) updateSet.name = req.body.name;
      if (req.body.params !== undefined) {
        const resolvedParams = await resolveParams(existing.taskType, req.body.params);
        if ('error' in resolvedParams) {
          reply.code(400);
          return { error: resolvedParams.error };
        }
        updateSet.params = resolvedParams.value;
      }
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
      config: { audit: { action: 'server.scheduled_task.delete', resource: 'scheduled_task' } },
      schema: { params: taskParams },
    },
    async (req, reply) => {
      const server = await loadServer(req.params.id);
      if (!server) {
        reply.code(404);
        return { error: 'not_found' };
      }

      const existing = await app.db.query.scheduledTasks.findFirst({
        where: and(
          eq(scheduledTasks.id, req.params.taskId),
          eq(scheduledTasks.serverId, req.params.id),
        ),
      });
      if (!existing) {
        reply.code(404);
        return { error: 'not_found' };
      }

      const denied = taskTypeGuard(req, reply, existing.taskType);
      if (denied) return denied;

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
