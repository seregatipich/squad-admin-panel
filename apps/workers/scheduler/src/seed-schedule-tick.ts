import type { Diag } from '@squad/diag';
import type { RconOperatorCommandName } from '@squad/shared-types';
import { resolveCronDueOccurrence, type SendRconCommandInput } from './due-occurrence.js';

/** One row of the `seed_schedule` table (SEED-3, #142). */
export interface SeedScheduleEntry {
  id: string;
  serverId: string;
  startsAt: Date;
  seedLayer: string;
  broadcastText: string | null;
  /** Minutes before the scheduled occurrence when subscribers are notified. */
  notifyMinutesBefore: number;
  /** 5-field cron expression, UTC. Null = one-off (fires once, at `startsAt`). */
  recurrence: string | null;
  lastExecutedAt: Date | null;
  createdAt: Date;
}

export type SeedingLiveness = 'seeding' | 'live' | 'unknown';

interface SeedScheduleAuditEntry {
  actor: { kind: 'system'; label: 'seed-scheduler' };
  actionType:
    | 'server.seed_schedule.execute'
    | 'server.seed_schedule.skip_depot_update'
    | 'seed.call_sent';
  targetType: 'seed_schedule';
  targetId: string;
  context: Record<string, unknown>;
}

export interface SeedScheduleTickDeps {
  now?: Date;
  loadEnabledEntries(): Promise<SeedScheduleEntry[]>;
  isDepotUpdating(): Promise<boolean>;
  getSeedingLiveness(serverId: string): Promise<SeedingLiveness>;
  /**
   * Enqueues the command under `requestId`; worker-rcon runs a request id at
   * most once, so re-sending an occurrence whose cursor write failed is a no-op.
   */
  sendRconCommand(input: SendRconCommandInput, requestId: string): Promise<void>;
  /** Best-effort notification for a scheduled occurrence; must be idempotent. */
  notifySeeders?(entry: SeedScheduleEntry, occurrence: Date): Promise<void>;
  setLastExecutedAt(entryId: string, executedAt: Date): Promise<void>;
  writeAuditEntry(entry: SeedScheduleAuditEntry): Promise<void>;
  /**
   * Occurrences (`<entry id>:<ISO time>`) whose depot-update skip is already
   * audited, so a depot update lasting many ticks appends one row instead of
   * one per tick. Must outlive a single tick: the runtime deps supply a
   * long-lived set.
   */
  auditedDepotSkips?: Set<string>;
  diag: Pick<Diag, 'emit'>;
}

export interface SeedScheduleTickResult {
  executed: number;
  skippedDepotUpdate: number;
}

/**
 * Resolves the single cron/one-off occurrence (if any) that is due for
 * `entry` as of `now`, or `null` when nothing is due. A one-off entry fires
 * once at `startsAt`; see {@link resolveCronDueOccurrence} for the rules.
 */
export function resolveDueOccurrence(entry: SeedScheduleEntry, now: Date): Date | null {
  return resolveCronDueOccurrence({ ...entry, oneOffAt: entry.startsAt }, now);
}

/**
 * RCON request id of one seed-schedule occurrence's `step` (the layer change
 * or the broadcast). Deterministic, so a tick that re-sends the occurrence
 * (its cursor write failed) reuses the id and worker-rcon drops the duplicate.
 */
export function seedScheduleRequestId(
  entryId: string,
  occurrence: Date,
  step: 'layer' | 'broadcast',
): string {
  return `seed-schedule:${entryId}:${occurrence.toISOString()}:${step}`;
}

/**
 * Resolves the occurrence whose notification lead-time window contains `now`.
 * The runtime dependency uses a Redis cooldown to make repeated scheduler
 * ticks idempotent while the same occurrence remains inside that window.
 */
export function resolveNotificationOccurrence(entry: SeedScheduleEntry, now: Date): Date | null {
  if (entry.notifyMinutesBefore <= 0) return null;
  return resolveDueOccurrence(entry, new Date(now.getTime() + entry.notifyMinutesBefore * 60_000));
}

/**
 * SEED-3 (#142): executes every due `seed_schedule` entry — one-off entries
 * fire once at `startsAt`, recurring entries fire on each cron occurrence —
 * via the worker-rcon command stream: `AdminChangeLayer` when the server's
 * SEED-1 redis state is `seeding` (or absent/unknown, i.e. not yet observed
 * as live), `AdminSetNextLayer` when it is `live`, plus an optional
 * `AdminBroadcast` when `broadcastText` is set (best-effort: once the layer
 * change is queued a failing broadcast is only reported, never re-sent). Skips (without advancing the
 * execution cursor, so the same occurrence retries next tick) while a depot
 * update is in progress (redis `depot:updating`), auditing the skip once per
 * occurrence. Every execution is written to `audit_log` with actor
 * `{kind:'system', label:'seed-scheduler'}`.
 *
 * If the layer-change enqueue (or the liveness read) throws, `lastExecutedAt` is deliberately left
 * unset so the occurrence is retried on the next tick rather than silently
 * dropped. Commands carry a request id derived from the occurrence
 * ({@link seedScheduleRequestId}), so when the cursor write fails after the
 * enqueue, the next tick's re-send is dropped by worker-rcon instead of
 * changing the layer twice. Each entry is isolated: one failing entry is
 * reported as `seed_schedule.entry_failed` and the rest still run.
 */
export async function runSeedScheduleTick(
  deps: SeedScheduleTickDeps,
): Promise<SeedScheduleTickResult> {
  const now = deps.now ?? new Date();
  let executed = 0;
  let skippedDepotUpdate = 0;
  const auditedDepotSkips = deps.auditedDepotSkips ?? new Set<string>();

  try {
    const entries = await deps.loadEnabledEntries();

    for (const entry of entries) {
      // One entry's failure (a cursor or audit write) must not stop the
      // entries after it; the failed one is retried on the next tick.
      try {
        const occurrence = resolveDueOccurrence(entry, now);
        const notificationOccurrence = resolveNotificationOccurrence(entry, now);
        if (notificationOccurrence && deps.notifySeeders) {
          try {
            await deps.notifySeeders(entry, notificationOccurrence);
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            await deps.diag.emit({
              component: 'worker-scheduler',
              kind: 'seed_schedule.notify_failed',
              severity: 'error',
              message: `seed_schedule ${entry.id} notification failed: ${message}`,
              payload: { entry_id: entry.id, server_id: entry.serverId, err: message },
            });
          }
        }
        if (!occurrence) continue;

        const skipKey = `${entry.id}:${occurrence.toISOString()}`;
        if (await deps.isDepotUpdating()) {
          skippedDepotUpdate++;
          if (auditedDepotSkips.has(skipKey)) continue;
          await deps.writeAuditEntry({
            actor: { kind: 'system', label: 'seed-scheduler' },
            actionType: 'server.seed_schedule.skip_depot_update',
            targetType: 'seed_schedule',
            targetId: entry.id,
            context: { server_id: entry.serverId, occurrence: occurrence.toISOString() },
          });
          await deps.diag.emit({
            component: 'worker-scheduler',
            kind: 'seed_schedule.skipped_depot_update',
            severity: 'warn',
            message: `seed_schedule ${entry.id} skipped: depot update in progress`,
            payload: { entry_id: entry.id, server_id: entry.serverId },
          });
          auditedDepotSkips.add(skipKey);
          continue;
        }
        auditedDepotSkips.delete(skipKey);

        let command: RconOperatorCommandName;
        try {
          const liveness = await deps.getSeedingLiveness(entry.serverId);
          command = liveness === 'live' ? 'AdminSetNextLayer' : 'AdminChangeLayer';
          await deps.sendRconCommand(
            { serverId: entry.serverId, command, args: [entry.seedLayer] },
            seedScheduleRequestId(entry.id, occurrence, 'layer'),
          );
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          await deps.diag.emit({
            component: 'worker-scheduler',
            kind: 'seed_schedule.rcon_failed',
            severity: 'error',
            message: `seed_schedule ${entry.id} rcon enqueue failed: ${message}`,
            payload: { entry_id: entry.id, server_id: entry.serverId, err: message },
          });
          continue;
        }

        // The layer change is queued, so the occurrence is consumed from here on:
        // a failed broadcast must not send the change again on the next tick.
        // Should this cursor write fail, the next tick re-sends both commands
        // under the same request ids and worker-rcon drops the duplicates.
        await deps.setLastExecutedAt(entry.id, occurrence);
        if (entry.broadcastText) {
          try {
            await deps.sendRconCommand(
              { serverId: entry.serverId, command: 'AdminBroadcast', args: [entry.broadcastText] },
              seedScheduleRequestId(entry.id, occurrence, 'broadcast'),
            );
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            await deps.diag.emit({
              component: 'worker-scheduler',
              kind: 'seed_schedule.broadcast_failed',
              severity: 'error',
              message: `seed_schedule ${entry.id} broadcast enqueue failed: ${message}`,
              payload: { entry_id: entry.id, server_id: entry.serverId, err: message },
            });
          }
        }
        await deps.writeAuditEntry({
          actor: { kind: 'system', label: 'seed-scheduler' },
          actionType: 'server.seed_schedule.execute',
          targetType: 'seed_schedule',
          targetId: entry.id,
          context: {
            server_id: entry.serverId,
            seed_layer: entry.seedLayer,
            command,
            occurrence: occurrence.toISOString(),
            broadcast: entry.broadcastText !== null,
          },
        });
        executed++;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await deps.diag.emit({
          component: 'worker-scheduler',
          kind: 'seed_schedule.entry_failed',
          severity: 'error',
          message: `seed_schedule ${entry.id} failed: ${message}`,
          payload: { entry_id: entry.id, server_id: entry.serverId, err: message },
        });
      }
    }

    if (executed > 0 || skippedDepotUpdate > 0) {
      await deps.diag.emit({
        component: 'worker-scheduler',
        kind: 'seed_schedule.run_ok',
        severity: 'info',
        message: `executed ${executed} seed_schedule entr${executed === 1 ? 'y' : 'ies'}`,
        payload: { executed, skipped_depot_update: skippedDepotUpdate },
      });
    }
    return { executed, skippedDepotUpdate };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await deps.diag.emit({
      component: 'worker-scheduler',
      kind: 'seed_schedule.run_failed',
      severity: 'error',
      message: `seed_schedule tick failed: ${message}`,
      payload: { err: message },
    });
    throw err;
  }
}
