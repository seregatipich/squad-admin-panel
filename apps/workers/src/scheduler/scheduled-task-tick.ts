import type { Diag } from '@squad/diag';
import { findUnresolvedTokens } from '@squad/shared-config/message-tokens';
import { errorMessage, type RconOperatorCommandName } from '@squad/shared-types';
import { resolveCronDueOccurrence, type SendRconCommandInput } from './due-occurrence.js';

/** Server action a scheduled task performs when it becomes due (AUTO-2, #73). */
type ScheduledTaskType = 'restart' | 'set_next_layer' | 'change_layer' | 'broadcast';

/** Structured parameters carried by a task, discriminated by `taskType`. */
interface ScheduledTaskParams {
  layer?: string;
  message?: string;
  /** Ordered rotation of broadcast texts (MSG-4, #187); overrides `message` when present. */
  messages?: string[];
  templateIds?: string[];
}

/** One enabled row of the `scheduled_tasks` table. */
export interface ScheduledTaskEntry {
  id: string;
  serverId: string;
  /** `servers.display_name` of the target; substituted for `{server}` in broadcast texts. */
  serverName: string;
  name: string;
  taskType: ScheduledTaskType;
  params: ScheduledTaskParams;
  /** One-off execution instant; null when the task is purely recurring. */
  scheduledAt: Date | null;
  /** 5-field cron expression, UTC. Null = one-off. */
  recurrence: string | null;
  lastExecutedAt: Date | null;
  /** Index into `params.messages` that fires next for a rotating broadcast (MSG-4, #187). */
  rotationIndex: number;
  /** Player who created the task; the author of the chat echo. Null → echo skipped. */
  createdBy: string | null;
  createdAt: Date;
}

type ScheduledTaskRunStatus = 'executed' | 'skipped_depot_update' | 'failed';

export interface ScheduledTaskRunRecord {
  taskId: string;
  executedAt: Date;
  status: ScheduledTaskRunStatus;
  detail: Record<string, unknown>;
}

interface ScheduledTaskAuditEntry {
  actor: { kind: 'system'; label: 'task-scheduler' };
  actionType: 'server.scheduled_task.execute' | 'server.scheduled_task.skip_depot_update';
  targetType: 'scheduled_task';
  targetId: string;
  context: Record<string, unknown>;
}

/** Echo of a scheduled broadcast into `chat_messages` (MSG-3/MSG-4). */
export interface ScheduledBroadcastEcho {
  serverId: string;
  authorPlayerId: string;
  message: string;
  sentAt: Date;
}

export interface ScheduledTaskTickDeps {
  now?: Date;
  loadEnabledTasks(): Promise<ScheduledTaskEntry[]>;
  isDepotUpdating(): Promise<boolean>;
  /**
   * Enqueues the command under `requestId`; worker-rcon runs a request id at
   * most once, so re-dispatching an occurrence whose cursor write failed is a
   * no-op for RCON task types.
   */
  sendRconCommand(input: SendRconCommandInput, requestId: string): Promise<void>;
  /**
   * Restarts a server via the SRV-3 container-restart mechanism. The restart
   * goes through the host bridge, which does not dedupe, so `requestId` (the
   * occurrence's {@link scheduledTaskRequestId}) lets the implementation claim
   * the occurrence first: re-dispatching one whose cursor write failed must not
   * restart the server a second time.
   */
  restartServer(serverId: string, requestId: string): Promise<void>;
  setLastExecutedAt(taskId: string, executedAt: Date): Promise<void>;
  /** Advances a rotating broadcast's cursor after a successful dispatch (MSG-4, #187). */
  advanceRotationIndex(taskId: string, nextIndex: number): Promise<void>;
  /** Records a scheduled broadcast in `chat_messages` (scope broadcast, source panel). */
  echoBroadcastToChat(echo: ScheduledBroadcastEcho): Promise<void>;
  recordRun(run: ScheduledTaskRunRecord): Promise<void>;
  writeAuditEntry(entry: ScheduledTaskAuditEntry): Promise<void>;
  diag: Pick<Diag, 'emit'>;
  /**
   * Retry bookkeeping for transiently failing occurrences, keyed by task id and
   * occurrence. Supplied by the long-lived worker so a failing task backs off
   * and is eventually given up on (#1016); when omitted every tick retries.
   */
  retries?: Map<string, TaskRetryState>;
}

/** Failed-dispatch count and earliest next attempt for one task occurrence. */
interface TaskRetryState {
  attempts: number;
  nextAttemptAt: number;
}

/** A transient failure is abandoned (cursor advanced) after this many attempts. */
const MAX_DISPATCH_ATTEMPTS = 5;
const RETRY_BASE_DELAY_MS = 30_000;
const RETRY_MAX_DELAY_MS = 10 * 60_000;

export interface ScheduledTaskTickResult {
  executed: number;
  skippedDepotUpdate: number;
  failed: number;
}

/**
 * Marks a dispatch failure as permanent — no retry can ever succeed (e.g.
 * `restartServer` throws this for a `runtime='external'` or soft-deleted
 * server; deps.ts is the only thrower). {@link runScheduledTaskTick}'s catch
 * block advances the cursor past a permanent failure instead of leaving it
 * unset, so the entry is not retried every tick forever (#1016) — a
 * transient failure (RCON enqueue error, DB hiccup) still leaves the cursor
 * unset so the next tick retries it.
 */
export class PermanentTaskDispatchError extends Error {}

/**
 * Resolves the single cron/one-off occurrence (if any) that is due for `entry`
 * as of `now`, or `null` when nothing is due. A one-off task fires at
 * `scheduledAt`; a row with neither `recurrence` nor `scheduledAt` is never due
 * (the DB check constraint forbids it, but a stale row is treated
 * defensively). See {@link resolveCronDueOccurrence} for the rules.
 */
export function resolveDueOccurrence(entry: ScheduledTaskEntry, now: Date): Date | null {
  return resolveCronDueOccurrence({ ...entry, oneOffAt: entry.scheduledAt }, now);
}

/**
 * Request id of one scheduled-task occurrence. Deterministic, so a tick that
 * re-dispatches the occurrence (its cursor write failed) reuses the id:
 * worker-rcon drops the duplicate RCON command instead of changing the layer
 * or broadcasting twice, and `restartServer` finds its claim on the id and
 * skips the second restart.
 */
export function scheduledTaskRequestId(taskId: string, occurrence: Date): string {
  return `scheduled-task:${taskId}:${occurrence.toISOString()}`;
}

/**
 * Dispatches the RCON/restart action for a task. Restart uses the SRV-3
 * container-restart boundary (`deps.restartServer`); the layer and broadcast
 * types enqueue the corresponding operator command on worker-rcon's stream.
 * Both paths carry {@link scheduledTaskRequestId} for `occurrence` so a
 * re-dispatch of the same occurrence has no second effect.
 * Throws when a layer/broadcast task is missing its required `params` value —
 * the caller records that as a `failed` run.
 */
async function dispatchTask(
  entry: ScheduledTaskEntry,
  occurrence: Date,
  deps: ScheduledTaskTickDeps,
): Promise<{ command: string; broadcast?: { text: string; listLength: number } }> {
  switch (entry.taskType) {
    case 'restart':
      await deps.restartServer(entry.serverId, scheduledTaskRequestId(entry.id, occurrence));
      return { command: 'restart' };
    case 'set_next_layer':
    case 'change_layer': {
      const layer = entry.params.layer;
      if (!layer)
        throw new Error(`scheduled_task ${entry.id} (${entry.taskType}) is missing a layer`);
      const command: RconOperatorCommandName =
        entry.taskType === 'change_layer' ? 'AdminChangeLayer' : 'AdminSetNextLayer';
      await deps.sendRconCommand(
        { serverId: entry.serverId, command, args: [layer] },
        scheduledTaskRequestId(entry.id, occurrence),
      );
      return { command };
    }
    case 'broadcast': {
      // MSG-4 (#187): a rotating broadcast carries `messages`; a legacy single
      // broadcast carries `message`. Fire the entry at the current cursor.
      const list = entry.params.messages ?? (entry.params.message ? [entry.params.message] : []);
      if (list.length === 0)
        throw new Error(`scheduled_task ${entry.id} (broadcast) is missing a message`);
      const template = list[entry.rotationIndex % list.length];
      if (template === undefined)
        throw new Error(`scheduled_task ${entry.id} (broadcast) has no message at rotation cursor`);
      // Texts are stored with the raw token so a broadcast fanned out to several
      // servers names each target, not the server it was authored on (#640).
      const text = template.replace(/\{server\}/g, () => entry.serverName);
      // A broadcast has no addressee, so a surviving token would reach every
      // player as written; fail the run (recorded, not retried) instead.
      const unresolved = findUnresolvedTokens(text);
      if (unresolved.length > 0)
        throw new Error(
          `scheduled_task ${entry.id} (broadcast) still contains ${unresolved.join(', ')} after substitution`,
        );
      await deps.sendRconCommand(
        { serverId: entry.serverId, command: 'AdminBroadcast', args: [text] },
        scheduledTaskRequestId(entry.id, occurrence),
      );
      return { command: 'AdminBroadcast', broadcast: { text, listLength: list.length } };
    }
  }
}

/**
 * AUTO-2 (#73): executes every due `scheduled_tasks` row — one-off tasks fire
 * once at `scheduledAt`, recurring tasks fire on each cron occurrence — by
 * restarting the server (SRV-3) or enqueuing an operator RCON command
 * (`AdminSetNextLayer`/`AdminChangeLayer`/`AdminBroadcast`). Every attempt is
 * appended to `scheduled_task_runs` via `recordRun`.
 *
 * While a depot update is in progress (redis `depot:updating`) a due task is
 * skipped without advancing its cursor (so it retries next tick), recorded as
 * `skipped_depot_update`, and audited. When dispatch throws, the run is
 * recorded as `failed` and the cursor is likewise left unset so the occurrence
 * retries rather than being silently dropped. Successful executions advance the
 * cursor and write an `audit_log` entry with actor
 * `{kind:'system', label:'task-scheduler'}`.
 */
export async function runScheduledTaskTick(
  deps: ScheduledTaskTickDeps,
): Promise<ScheduledTaskTickResult> {
  const now = deps.now ?? new Date();
  let executed = 0;
  let skippedDepotUpdate = 0;
  let failed = 0;

  try {
    for (const entry of await deps.loadEnabledTasks()) {
      const occurrence = resolveDueOccurrence(entry, now);
      if (!occurrence) continue;

      const retryKey = `${entry.id}:${occurrence.getTime()}`;
      const retryState = deps.retries?.get(retryKey);
      if (retryState && retryState.nextAttemptAt > now.getTime()) continue;

      if (await deps.isDepotUpdating()) {
        skippedDepotUpdate++;
        await deps.recordRun({
          taskId: entry.id,
          executedAt: now,
          status: 'skipped_depot_update',
          detail: { occurrence: occurrence.toISOString(), task_type: entry.taskType },
        });
        await deps.writeAuditEntry({
          actor: { kind: 'system', label: 'task-scheduler' },
          actionType: 'server.scheduled_task.skip_depot_update',
          targetType: 'scheduled_task',
          targetId: entry.id,
          context: { server_id: entry.serverId, occurrence: occurrence.toISOString() },
        });
        await deps.diag.emit({
          component: 'worker-scheduler',
          kind: 'scheduled_task.skipped_depot_update',
          severity: 'warn',
          message: `scheduled_task ${entry.id} skipped: depot update in progress`,
          payload: { task_id: entry.id, server_id: entry.serverId },
        });
        continue;
      }

      let command: string;
      let broadcast: { text: string; listLength: number } | undefined;
      try {
        ({ command, broadcast } = await dispatchTask(entry, occurrence, deps));
      } catch (err) {
        failed++;
        const message = errorMessage(err);
        const attempts = (retryState?.attempts ?? 0) + 1;
        const exhausted = attempts >= MAX_DISPATCH_ATTEMPTS;
        const permanent = err instanceof PermanentTaskDispatchError || exhausted;
        await deps.recordRun({
          taskId: entry.id,
          executedAt: now,
          status: 'failed',
          detail: {
            occurrence: occurrence.toISOString(),
            task_type: entry.taskType,
            error: message,
            permanent,
            attempts,
          },
        });
        await deps.diag.emit({
          component: 'worker-scheduler',
          kind: 'scheduled_task.dispatch_failed',
          severity: 'error',
          message: `scheduled_task ${entry.id} dispatch failed: ${message}`,
          payload: { task_id: entry.id, server_id: entry.serverId, err: message, permanent },
        });
        // A permanent failure (external/deleted server) can never succeed on
        // retry, so advance the cursor past it — otherwise it dispatches and
        // fails again on every 30s tick forever (#1016). A transient failure
        // leaves the cursor unset so the next tick retries it, as before.
        if (permanent) {
          deps.retries?.delete(retryKey);
          await deps.setLastExecutedAt(entry.id, occurrence);
        } else {
          // Exponential backoff so a persistent transient failure does not
          // write a failed run and an error diag on every tick (#1016).
          deps.retries?.set(retryKey, {
            attempts,
            nextAttemptAt:
              now.getTime() + Math.min(RETRY_BASE_DELAY_MS * 2 ** attempts, RETRY_MAX_DELAY_MS),
          });
        }
        continue;
      }

      deps.retries?.delete(retryKey);
      // The dispatch already happened, so a bookkeeping failure must not abort
      // the tick: the remaining tasks still need to run (#1015).
      try {
        await recordSuccessfulDispatch(entry, occurrence, command, broadcast, now, deps);
        executed++;
      } catch (err) {
        const message = errorMessage(err);
        await deps.diag.emit({
          component: 'worker-scheduler',
          kind: 'scheduled_task.bookkeeping_failed',
          severity: 'error',
          message: `scheduled_task ${entry.id} dispatched but bookkeeping failed: ${message}`,
          payload: { task_id: entry.id, server_id: entry.serverId, err: message },
        });
      }
    }

    if (executed > 0 || skippedDepotUpdate > 0 || failed > 0) {
      await deps.diag.emit({
        component: 'worker-scheduler',
        kind: 'scheduled_task.run_ok',
        severity: 'info',
        message: `executed ${executed} scheduled task${executed === 1 ? '' : 's'}`,
        payload: { executed, skipped_depot_update: skippedDepotUpdate, failed },
      });
    }
    return { executed, skippedDepotUpdate, failed };
  } catch (err) {
    const message = errorMessage(err);
    await deps.diag.emit({
      component: 'worker-scheduler',
      kind: 'scheduled_task.run_failed',
      severity: 'error',
      message: `scheduled task tick failed: ${message}`,
      payload: { err: message },
    });
    throw err;
  }
}

/**
 * Advances the cursor and records the audit trail after a successful dispatch.
 * The cursor moves first so a later failure cannot re-dispatch the occurrence.
 */
async function recordSuccessfulDispatch(
  entry: ScheduledTaskEntry,
  occurrence: Date,
  command: string,
  broadcast: { text: string; listLength: number } | undefined,
  now: Date,
  deps: ScheduledTaskTickDeps,
): Promise<void> {
  await deps.setLastExecutedAt(entry.id, occurrence);

  const detail: Record<string, unknown> = {
    occurrence: occurrence.toISOString(),
    task_type: entry.taskType,
    command,
  };

  // MSG-4 (#187): advance the rotation cursor and echo the broadcast into
  // chat. Both run only after the RCON dispatch succeeded; an echo failure
  // is logged but never downgrades the already-executed run.
  if (broadcast) {
    detail.message = broadcast.text;
    if (broadcast.listLength > 1) {
      await deps.advanceRotationIndex(entry.id, (entry.rotationIndex + 1) % broadcast.listLength);
    }
    if (entry.createdBy !== null) {
      try {
        await deps.echoBroadcastToChat({
          serverId: entry.serverId,
          authorPlayerId: entry.createdBy,
          message: broadcast.text,
          sentAt: now,
        });
        detail.echo = 'sent';
      } catch (err) {
        const message = errorMessage(err);
        detail.echo = 'failed';
        detail.echo_error = message;
        await deps.diag.emit({
          component: 'worker-scheduler',
          kind: 'scheduled_task.echo_failed',
          severity: 'warn',
          message: `scheduled_task ${entry.id} broadcast echo failed: ${message}`,
          payload: { task_id: entry.id, server_id: entry.serverId, err: message },
        });
      }
    } else {
      detail.echo = 'skipped_no_author';
    }
  }

  await deps.recordRun({
    taskId: entry.id,
    executedAt: now,
    status: 'executed',
    detail,
  });
  await deps.writeAuditEntry({
    actor: { kind: 'system', label: 'task-scheduler' },
    actionType: 'server.scheduled_task.execute',
    targetType: 'scheduled_task',
    targetId: entry.id,
    context: {
      server_id: entry.serverId,
      task_type: entry.taskType,
      command,
      occurrence: occurrence.toISOString(),
    },
  });
}
