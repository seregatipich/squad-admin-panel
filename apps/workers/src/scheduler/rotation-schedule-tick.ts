import type { Diag } from '@squad/diag';
import { errorMessage, type RconOperatorCommandName } from '@squad/shared-types';

/** One enabled row from `rotation_schedule` (ROT-4, #147). */
export interface RotationScheduleEntry {
  id: string;
  serverId: string;
  scheduledAt: Date;
  layer: string;
  mode: 'set_next' | 'force_change';
  lastExecutedAt: Date | null;
}

interface RotationScheduleAuditEntry {
  actor: { kind: 'system'; label: 'rotation-scheduler' };
  actionType:
    | 'server.rotation_schedule.execute'
    | 'server.rotation_schedule.skip_depot_update'
    | 'server.rotation_schedule.skip_expired';
  targetType: 'rotation_schedule';
  targetId: string;
  context: Record<string, unknown>;
}

/**
 * How late (past `scheduledAt`) a one-off rotation entry may still fire
 * (#1004). Without a bound, an entry queued while the worker/bridge/Redis was
 * down fires unconditionally on recovery, changing the map mid-match at an
 * unpredictable time — worse for `force_change` (`AdminChangeLayer`, which
 * cuts the round short) than for `set_next` (`AdminSetNextLayer`, which only
 * takes effect at the next natural map change). Both share one conservative
 * window here; there is no evidence a longer allowance for `set_next` is
 * worth the extra branch.
 */
const ROTATION_SCHEDULE_MAX_LATENESS_MS = 15 * 60_000;

export interface RotationScheduleTickDeps {
  now?: Date;
  loadEnabledEntries(): Promise<RotationScheduleEntry[]>;
  isDepotUpdating(): Promise<boolean>;
  /**
   * Enqueues the command under `requestId`; worker-rcon runs a request id at
   * most once, so re-sending an occurrence whose cursor write failed is a no-op.
   */
  sendRconCommand(
    input: {
      serverId: string;
      command: RconOperatorCommandName;
      args: string[];
    },
    requestId: string,
  ): Promise<void>;
  setLastExecutedAt(entryId: string, executedAt: Date): Promise<void>;
  writeAuditEntry(entry: RotationScheduleAuditEntry): Promise<void>;
  /**
   * Occurrences (`<entry id>:<ISO time>`) whose depot-update skip is already
   * audited. Keeps a depot update that lasts many ticks from appending one
   * identical row per tick to the append-only audit chain; the set must
   * outlive a single tick, so the runtime deps supply a long-lived one.
   */
  auditedDepotSkips?: Set<string>;
  diag: Pick<Diag, 'emit'>;
}

export interface RotationScheduleTickResult {
  executed: number;
  skippedDepotUpdate: number;
}

/**
 * RCON request id of one rotation-schedule occurrence. Deterministic, so a
 * tick that re-sends the occurrence (its cursor write failed) reuses the id and
 * worker-rcon's done marker drops the duplicate instead of cutting the round
 * again.
 */
export function rotationScheduleRequestId(entryId: string, occurrence: Date): string {
  return `rotation-schedule:${entryId}:${occurrence.toISOString()}`;
}

/** Returns the one-off schedule occurrence when it is due and not yet executed. */
export function resolveDueRotationSchedule(entry: RotationScheduleEntry, now: Date): Date | null {
  if (entry.lastExecutedAt !== null || entry.scheduledAt.getTime() > now.getTime()) return null;
  return entry.scheduledAt;
}

/**
 * Executes due rotation changes through worker-rcon and records their audit
 * trail. The command is enqueued before the cursor moves, under a request id
 * derived from the occurrence ({@link rotationScheduleRequestId}): when the
 * cursor write fails the next tick re-sends the occurrence and worker-rcon
 * drops the duplicate. Each entry is isolated, so one failing entry is
 * reported as `rotation_schedule.entry_failed` and the rest still run.
 */
export async function runRotationScheduleTick(
  deps: RotationScheduleTickDeps,
): Promise<RotationScheduleTickResult> {
  const now = deps.now ?? new Date();
  let executed = 0;
  let skippedDepotUpdate = 0;
  const auditedDepotSkips = deps.auditedDepotSkips ?? new Set<string>();
  // The flag is global, so it is read once per tick, and only when something is due.
  let depotUpdating: boolean | undefined;

  try {
    for (const entry of await deps.loadEnabledEntries()) {
      // One entry's failure (a cursor or audit write) must not stop the
      // entries after it; the failed one is retried on the next tick.
      try {
        const occurrence = resolveDueRotationSchedule(entry, now);
        if (!occurrence) continue;

        // #1004: a one-off entry more than ROTATION_SCHEDULE_MAX_LATENESS_MS
        // past its scheduledAt is stale — likely queued while the worker,
        // bridge, or Redis was down — and firing it now would change the map
        // mid-match at an unpredictable time. Advance the cursor so it is
        // marked done rather than retried forever, and audit the skip.
        if (now.getTime() - occurrence.getTime() > ROTATION_SCHEDULE_MAX_LATENESS_MS) {
          await deps.setLastExecutedAt(entry.id, occurrence);
          await deps.writeAuditEntry({
            actor: { kind: 'system', label: 'rotation-scheduler' },
            actionType: 'server.rotation_schedule.skip_expired',
            targetType: 'rotation_schedule',
            targetId: entry.id,
            context: {
              server_id: entry.serverId,
              occurrence: occurrence.toISOString(),
              late_by_ms: now.getTime() - occurrence.getTime(),
            },
          });
          await deps.diag.emit({
            component: 'worker-scheduler',
            kind: 'rotation_schedule.skip_expired',
            severity: 'warn',
            message: `rotation_schedule ${entry.id} skipped: ${Math.round(
              (now.getTime() - occurrence.getTime()) / 60_000,
            )} minutes late`,
            payload: { entry_id: entry.id, server_id: entry.serverId },
          });
          continue;
        }

        depotUpdating ??= await deps.isDepotUpdating();
        const skipKey = `${entry.id}:${occurrence.toISOString()}`;
        if (depotUpdating) {
          skippedDepotUpdate++;
          if (auditedDepotSkips.has(skipKey)) continue;
          await deps.writeAuditEntry({
            actor: { kind: 'system', label: 'rotation-scheduler' },
            actionType: 'server.rotation_schedule.skip_depot_update',
            targetType: 'rotation_schedule',
            targetId: entry.id,
            context: { server_id: entry.serverId, occurrence: occurrence.toISOString() },
          });
          auditedDepotSkips.add(skipKey);
          continue;
        }
        auditedDepotSkips.delete(skipKey);

        const command: RconOperatorCommandName =
          entry.mode === 'force_change' ? 'AdminChangeLayer' : 'AdminSetNextLayer';
        try {
          await deps.sendRconCommand(
            { serverId: entry.serverId, command, args: [entry.layer] },
            rotationScheduleRequestId(entry.id, occurrence),
          );
        } catch (error) {
          await deps.diag.emit({
            component: 'worker-scheduler',
            kind: 'rotation_schedule.rcon_failed',
            severity: 'error',
            message: `rotation_schedule ${entry.id} rcon enqueue failed: ${errorMessage(error)}`,
            payload: { entry_id: entry.id, server_id: entry.serverId },
          });
          continue;
        }

        await deps.setLastExecutedAt(entry.id, occurrence);
        await deps.writeAuditEntry({
          actor: { kind: 'system', label: 'rotation-scheduler' },
          actionType: 'server.rotation_schedule.execute',
          targetType: 'rotation_schedule',
          targetId: entry.id,
          context: {
            server_id: entry.serverId,
            layer: entry.layer,
            mode: entry.mode,
            command,
            occurrence: occurrence.toISOString(),
          },
        });
        executed++;
      } catch (error) {
        await deps.diag.emit({
          component: 'worker-scheduler',
          kind: 'rotation_schedule.entry_failed',
          severity: 'error',
          message: `rotation_schedule ${entry.id} failed: ${errorMessage(error)}`,
          payload: { entry_id: entry.id, server_id: entry.serverId, err: errorMessage(error) },
        });
      }
    }

    if (executed > 0 || skippedDepotUpdate > 0) {
      await deps.diag.emit({
        component: 'worker-scheduler',
        kind: 'rotation_schedule.run_ok',
        severity: 'info',
        message: `executed ${executed} rotation schedule entr${executed === 1 ? 'y' : 'ies'}`,
        payload: { executed, skipped_depot_update: skippedDepotUpdate },
      });
    }
    return { executed, skippedDepotUpdate };
  } catch (error) {
    await deps.diag.emit({
      component: 'worker-scheduler',
      kind: 'rotation_schedule.run_failed',
      severity: 'error',
      message: `rotation schedule tick failed: ${errorMessage(error)}`,
      payload: { err: errorMessage(error) },
    });
    throw error;
  }
}
