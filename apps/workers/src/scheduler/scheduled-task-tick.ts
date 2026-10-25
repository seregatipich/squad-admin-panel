import type { Diag } from '@squad/diag';
import { errorMessage } from '@squad/shared-types';
import { resolveCronDueOccurrence } from './due-occurrence.js';

/**
 * The only server action the scheduler executes (AUTO-2, #73): a container restart. In-game
 * broadcasts are not panel automation (#253), and map rotation is edited only as
 * `LayerRotation.cfg` (#206); `scheduled_tasks_task_type_check` admits nothing else (#254).
 */
export const EXECUTED_TASK_TYPE = 'restart';

/** One enabled restart row of the `scheduled_tasks` table. */
export interface ScheduledTaskEntry {
  id: string;
  serverId: string;
  /** One-off execution instant; null when the task is purely recurring. */
  scheduledAt: Date | null;
  /** 5-field cron expression, UTC. Null = one-off. */
  recurrence: string | null;
  lastExecutedAt: Date | null;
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

export interface ScheduledTaskTickDeps {
  now?: Date;
  /** Enabled restart tasks of live servers; see {@link EXECUTED_TASK_TYPE}. */
  loadEnabledTasks(): Promise<ScheduledTaskEntry[]>;
  isDepotUpdating(): Promise<boolean>;
  /**
   * Restarts a server via the SRV-3 container-restart mechanism. The restart
   * goes through the host bridge, which does not dedupe, so `requestId` (the
   * occurrence's {@link scheduledTaskRequestId}) lets the implementation claim
   * the occurrence first: re-dispatching one whose cursor write failed must not
   * restart the server a second time.
   */
  restartServer(serverId: string, requestId: string): Promise<void>;
  setLastExecutedAt(taskId: string, executedAt: Date): Promise<void>;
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
 * transient failure (bridge error, DB hiccup) still leaves the cursor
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
 * `restartServer` finds its claim on the id and skips the second restart.
 */
export function scheduledTaskRequestId(taskId: string, occurrence: Date): string {
  return `scheduled-task:${taskId}:${occurrence.toISOString()}`;
}

/**
 * AUTO-2 (#73): executes every due scheduled restart — one-off tasks fire
 * once at `scheduledAt`, recurring tasks fire on each cron occurrence — through
 * the SRV-3 container-restart boundary (`deps.restartServer`). Every attempt is
 * appended to `scheduled_task_runs` via `recordRun`.
 *
 * While a depot update is in progress (redis `depot:updating`) a due task is
 * skipped without advancing its cursor (so it retries next tick), recorded as
 * `skipped_depot_update`, and audited. When the restart throws, the run is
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
          detail: { occurrence: occurrence.toISOString(), task_type: EXECUTED_TASK_TYPE },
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

      try {
        await deps.restartServer(entry.serverId, scheduledTaskRequestId(entry.id, occurrence));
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
            task_type: EXECUTED_TASK_TYPE,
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
      // The restart already happened, so a bookkeeping failure must not abort
      // the tick: the remaining tasks still need to run (#1015).
      try {
        await recordSuccessfulDispatch(entry, occurrence, now, deps);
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
 * Advances the cursor and records the audit trail after a successful restart.
 * The cursor moves first so a later failure cannot re-dispatch the occurrence.
 */
async function recordSuccessfulDispatch(
  entry: ScheduledTaskEntry,
  occurrence: Date,
  now: Date,
  deps: ScheduledTaskTickDeps,
): Promise<void> {
  await deps.setLastExecutedAt(entry.id, occurrence);
  await deps.recordRun({
    taskId: entry.id,
    executedAt: now,
    status: 'executed',
    detail: {
      occurrence: occurrence.toISOString(),
      task_type: EXECUTED_TASK_TYPE,
      command: 'restart',
    },
  });
  await deps.writeAuditEntry({
    actor: { kind: 'system', label: 'task-scheduler' },
    actionType: 'server.scheduled_task.execute',
    targetType: 'scheduled_task',
    targetId: entry.id,
    context: {
      server_id: entry.serverId,
      task_type: EXECUTED_TASK_TYPE,
      command: 'restart',
      occurrence: occurrence.toISOString(),
    },
  });
}
