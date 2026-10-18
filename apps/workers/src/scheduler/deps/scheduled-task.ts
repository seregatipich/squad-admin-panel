import type { BridgeClient } from '@squad/bridge-client';
import { appendAuditEntry, type DatabaseClient } from '@squad/db';
import { chatMessages, scheduledTaskRuns, scheduledTasks, servers } from '@squad/db/schema';
import { and, eq, inArray, isNull, lt } from 'drizzle-orm';
import type Redis from 'ioredis';
import {
  EXECUTED_TASK_TYPES,
  PermanentTaskDispatchError,
  type ScheduledBroadcastEcho,
  type ScheduledTaskEntry,
  type ScheduledTaskRunRecord,
  type ScheduledTaskTickDeps,
} from '../scheduled-task-tick.js';
import { isDepotUpdating, sendRconCommand } from './shared.js';

/**
 * Loads enabled general scheduled tasks (AUTO-2, #73) for the scheduler tick, excluding
 * soft-deleted servers and rows of the removed layer task types ({@link EXECUTED_TASK_TYPES}).
 */
export async function loadEnabledScheduledTasks(db: DatabaseClient): Promise<ScheduledTaskEntry[]> {
  const rows = await db
    .select({
      id: scheduledTasks.id,
      serverId: scheduledTasks.serverId,
      serverName: servers.displayName,
      name: scheduledTasks.name,
      taskType: scheduledTasks.taskType,
      params: scheduledTasks.params,
      scheduledAt: scheduledTasks.scheduledAt,
      recurrence: scheduledTasks.recurrence,
      lastExecutedAt: scheduledTasks.lastExecutedAt,
      rotationIndex: scheduledTasks.rotationIndex,
      createdBy: scheduledTasks.createdBy,
      createdAt: scheduledTasks.createdAt,
    })
    .from(scheduledTasks)
    .innerJoin(servers, eq(servers.id, scheduledTasks.serverId))
    .where(
      and(
        eq(scheduledTasks.enabled, true),
        isNull(servers.deletedAt),
        inArray(scheduledTasks.taskType, [...EXECUTED_TASK_TYPES]),
      ),
    );
  return rows.map((row) => ({
    ...row,
    taskType: row.taskType as ScheduledTaskEntry['taskType'],
    params: row.params ?? {},
  }));
}

/** Advances a scheduled task's execution cursor after a successful dispatch. */
async function setScheduledTaskLastExecutedAt(
  db: DatabaseClient,
  taskId: string,
  executedAt: Date,
): Promise<void> {
  await db
    .update(scheduledTasks)
    .set({ lastExecutedAt: executedAt, updatedAt: new Date() })
    .where(eq(scheduledTasks.id, taskId));
}

/** Advances a rotating broadcast's cursor to `nextIndex` (MSG-4, #187). */
async function setScheduledTaskRotationIndex(
  db: DatabaseClient,
  taskId: string,
  nextIndex: number,
): Promise<void> {
  await db
    .update(scheduledTasks)
    .set({ rotationIndex: nextIndex, updatedAt: new Date() })
    .where(eq(scheduledTasks.id, taskId));
}

/**
 * Records a scheduled broadcast in `chat_messages` the same way the MSG-3
 * messaging route does — scope `broadcast`, source `panel`, authored by the
 * task's creator (`created_by`). Skipped by the tick when the task has no
 * author, since `chat_messages.player_id` is NOT NULL.
 */
async function echoScheduledBroadcast(
  db: DatabaseClient,
  echo: ScheduledBroadcastEcho,
): Promise<void> {
  await db.insert(chatMessages).values({
    playerId: echo.authorPlayerId,
    serverId: echo.serverId,
    scope: 'broadcast',
    source: 'panel',
    message: echo.message,
    sentAt: echo.sentAt,
  });
}

/** Appends one execution-history row to `scheduled_task_runs`. */
async function recordScheduledTaskRun(
  db: DatabaseClient,
  run: ScheduledTaskRunRecord,
): Promise<void> {
  await db.insert(scheduledTaskRuns).values({
    taskId: run.taskId,
    executedAt: run.executedAt,
    status: run.status,
    detail: run.detail,
  });
}

/**
 * Restarts a server via the SRV-3 container-restart mechanism — the same
 * `containerStop` + `containerStart` on `squad-<serverId>` that
 * `POST /api/v1/servers/:id/restart` performs, driven here through the host
 * bridge the scheduler already holds.
 *
 * A failed `containerStop` is tolerated only when `containerInspect` confirms
 * the container is no longer running; otherwise the stop error is rethrown,
 * because Docker's `start` on a still-running container is a silent no-op and
 * the run would be recorded as a successful restart that never happened
 * (#1002). This matches the API route's stop-failure handling.
 *
 * It does NOT reproduce the rest of that route: it does not publish to
 * `liveBus` (the scheduler worker has no websocket fan-out) or call
 * `relaunchSidecar` (API-only `apps/api/src/lib` logic worker packages do not
 * import — see `docs/development/conventions.md`), so a sidecar stopped
 * manually before the scheduled restart stays down. The `servers.status`
 * flip to `'starting'` is done by the caller, `createScheduledTaskDeps`.
 *
 * @throws The `containerStop` error when the container may still be running,
 *   or the `containerStart` error.
 */
export async function restartServerContainer(
  bridge: Pick<BridgeClient, 'containerStop' | 'containerStart' | 'containerInspect'>,
  serverId: string,
): Promise<void> {
  const name = `squad-${serverId}`;
  try {
    await bridge.containerStop({ name, timeout_sec: 60 });
  } catch (stopError) {
    const after = await bridge.containerInspect({ name }).catch(() => null);
    if (after?.running !== false) throw stopError;
  }
  await bridge.containerStart({ name });
}

/** Deletes `scheduled_task_runs` history older than `olderThan` (#1016). */
export async function pruneScheduledTaskRuns(db: DatabaseClient, olderThan: Date): Promise<void> {
  await db.delete(scheduledTaskRuns).where(lt(scheduledTaskRuns.executedAt, olderThan));
}

/**
 * How long a restart claim outlives its dispatch. The occurrence is re-detected
 * only while its cursor write keeps failing, so a day covers any realistic
 * database outage without blocking the next cron occurrence (which has its own
 * request id).
 */
const RESTART_CLAIM_TTL_SECONDS = 24 * 60 * 60;

/** Redis key claiming the restart of one scheduled-task occurrence. */
export function scheduledRestartClaimKey(requestId: string): string {
  return `scheduler:restart-claim:${requestId}`;
}

/**
 * Wires the scheduled-task tick to Postgres, Redis and the host bridge.
 *
 * `restartServer` is at-most-once per occurrence: it claims
 * {@link scheduledRestartClaimKey} (`SET NX`) before the bridge call, so when
 * the cursor write fails after a successful restart the next tick finds the
 * claim and does not restart the server again. A restart that throws releases
 * the claim so the retry can run; a process crash mid-restart keeps it, which
 * favours never restarting twice over finishing an interrupted restart.
 */
export function createScheduledTaskDeps(
  db: DatabaseClient,
  redis: Pick<Redis, 'get' | 'xadd' | 'set' | 'del'>,
  bridge: Pick<BridgeClient, 'containerStop' | 'containerStart' | 'containerInspect'>,
): Omit<ScheduledTaskTickDeps, 'now' | 'diag'> {
  return {
    retries: new Map(),
    loadEnabledTasks: () => loadEnabledScheduledTasks(db),
    isDepotUpdating: () => isDepotUpdating(redis),
    sendRconCommand: (input, requestId) => sendRconCommand(redis, input, requestId),
    restartServer: async (serverId, requestId) => {
      // A scheduled restart drives the panel's own container; an external
      // server's process is not ours to bounce, and a soft-deleted server's
      // container is gone too, so both are recorded as failed instead of
      // retrying forever against a non-existent container.
      const row = await db.query.servers.findFirst({
        where: and(eq(servers.id, serverId), isNull(servers.deletedAt)),
        columns: { runtime: true },
      });
      if (!row) {
        throw new PermanentTaskDispatchError(
          `server ${serverId} not found or deleted: restart is not available`,
        );
      }
      if (row.runtime === 'external') {
        throw new PermanentTaskDispatchError(
          `server ${serverId} is external: restart is not available`,
        );
      }
      const claimKey = scheduledRestartClaimKey(requestId);
      const claimed = await redis.set(claimKey, '1', 'EX', RESTART_CLAIM_TTL_SECONDS, 'NX');
      if (claimed !== 'OK') return;
      try {
        await restartServerContainer(bridge, serverId);
      } catch (err) {
        await redis.del(claimKey).catch(() => undefined);
        throw err;
      }
      // A server soft-deleted while its container restarted must not be set
      // live again: `servers_deleted_not_live_chk` would reject the update.
      await db
        .update(servers)
        .set({ status: 'starting', updatedAt: new Date() })
        .where(and(eq(servers.id, serverId), isNull(servers.deletedAt)));
    },
    setLastExecutedAt: (taskId, executedAt) =>
      setScheduledTaskLastExecutedAt(db, taskId, executedAt),
    advanceRotationIndex: (taskId, nextIndex) =>
      setScheduledTaskRotationIndex(db, taskId, nextIndex),
    echoBroadcastToChat: (echo) => echoScheduledBroadcast(db, echo),
    recordRun: (run) => recordScheduledTaskRun(db, run),
    writeAuditEntry: (entry) => appendAuditEntry(db, entry),
  };
}
