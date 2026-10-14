import { BridgeClient } from '@squad/bridge-client';
import { intervalMsFromEnv } from '@squad/shared-config';
import { integerEnv, runWorker } from '@squad/worker-kit';
import {
  createMapVoteDeps,
  createRotationProfileDeps,
  createRotationScheduleDeps,
  createScheduledTaskDeps,
  createSeasonFinalizeDeps,
  pruneScheduledTaskRuns,
} from './deps.js';
import { runMapVoteTick } from './map-vote-tick.js';
import {
  DEFAULT_ROTATION_PROFILE_APPLY_HOUR,
  runRotationProfileTick,
} from './rotation-profile-tick.js';
import { runRotationScheduleTick } from './rotation-schedule-tick.js';
import { runScheduledTaskTick } from './scheduled-task-tick.js';
import { runSeasonFinalizeTick } from './season-finalize-tick.js';
import { createSubTickRunner } from './sub-ticks.js';

const TICK_INTERVAL_MS = intervalMsFromEnv(process.env.SCHEDULER_INTERVAL_MS, 30_000);

const RUN_PRUNE_INTERVAL_MS = 60 * 60_000;
const DEFAULT_RUN_RETENTION_DAYS = 30;

/**
 * `worker-scheduler`: hosts the one-off rotation schedule, weekly
 * rotation profile, scheduled task, map vote and season finalize ticks. RCON changes are queued for worker-rcon; weekly profiles use
 * the host bridge to replace only the managed LayerRotation.cfg segment.
 *
 * The runner never starts a tick while the previous one still runs and waits for the tick in
 * flight at shutdown, before the database, the bridge and Redis are closed: a restart task waits
 * up to two minutes for `containerStop`, and a second tick would read the task as still due and
 * dispatch it again (#999, #1000, #1015).
 */
runWorker({
  name: 'scheduler',
  entrypoint: import.meta.url,
  postgres: { drizzle: true },
  setup: ({ log, db, redis, diag }) => {
    /** When the last tick finished; shown as the heartbeat status. */
    let lastTickAt: string | null = null;
    const bridge = new BridgeClient({
      socketPath: process.env.PANEL_BRIDGE_SOCKET ?? '/run/panel-host-bridge/bridge.sock',
      onLog: (message, meta, level) => log[level ?? 'info']({ ...meta }, message),
    });
    const rotationScheduleDeps = createRotationScheduleDeps(db, redis);
    const rotationProfileDeps = createRotationProfileDeps(db, bridge);
    const scheduledTaskDeps = createScheduledTaskDeps(db, redis, bridge);
    const mapVoteDeps = createMapVoteDeps(db, redis);
    const seasonFinalizeDeps = createSeasonFinalizeDeps(db, redis);
    const profileApplyHour = integerEnv(
      'ROTATION_PROFILE_APPLY_HOUR',
      DEFAULT_ROTATION_PROFILE_APPLY_HOUR,
      { min: 0, max: 23 },
    );

    const runRetentionMs =
      integerEnv('SCHEDULER_RUN_RETENTION_DAYS', DEFAULT_RUN_RETENTION_DAYS, {
        min: 1,
        max: 36_500,
      }) * 86_400_000;
    let lastRunPruneAt = 0;

    /** Drops `scheduled_task_runs` rows past their retention, at most hourly (#1016). */
    async function pruneRunHistoryIfDue(): Promise<void> {
      const nowMs = Date.now();
      if (nowMs - lastRunPruneAt < RUN_PRUNE_INTERVAL_MS) return;
      lastRunPruneAt = nowMs;
      await pruneScheduledTaskRuns(db, new Date(nowMs - runRetentionMs));
    }

    const runSubTicks = createSubTickRunner({
      failed: (name, err) => log.error({ err: err.message, tick: name }, 'scheduler tick failed'),
      skipped: (name) =>
        log.warn({ tick: name }, 'scheduler tick skipped: its previous run is still going'),
    });

    /**
     * Runs every scheduler tick concurrently. A tick that throws or outruns its
     * deadline is logged under its own name and does not hide the others' results
     * or stall the heartbeat; see `createSubTickRunner`.
     */
    async function tick(): Promise<void> {
      const ticks = {
        rotationSchedule: () => runRotationScheduleTick({ ...rotationScheduleDeps, diag }),
        rotationProfile: () =>
          runRotationProfileTick({ ...rotationProfileDeps, applyHour: profileApplyHour, diag }),
        scheduledTask: async () => {
          const result = await runScheduledTaskTick({ ...scheduledTaskDeps, diag });
          await pruneRunHistoryIfDue();
          return result;
        },
        mapVote: () => runMapVoteTick({ ...mapVoteDeps, diag }),
        seasonFinalize: () => runSeasonFinalizeTick({ ...seasonFinalizeDeps, diag }),
      };
      const results = await runSubTicks(ticks);
      lastTickAt = new Date().toISOString();
      log.info({ results }, 'scheduler tick');
    }

    return {
      heartbeatStatus: () => (lastTickAt ? `running (last tick ${lastTickAt})` : 'starting'),
      // Connect eagerly for the log line and early failure signal, but do NOT die if the bridge
      // is not up: `BridgeClient` dials on demand (`packages/bridge-client/src/client.ts`), so
      // every later call reconnects on its own. Only the rotation-profile and scheduled-task
      // ticks need it; refusing to boot took the others down too.
      beforeFirstTick: () =>
        bridge
          .connect()
          .catch((err: Error) => log.warn({ err: err.message }, 'bridge not reachable at startup')),
      ticks: [{ intervalMs: TICK_INTERVAL_MS, run: tick, failureMessage: 'scheduler tick failed' }],
      cleanup: () => bridge.close(),
    };
  },
});
