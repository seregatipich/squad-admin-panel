import { BridgeClient } from '@squad/bridge-client';
import {
  BRIDGE_SOCKET_DISABLED,
  intervalMsFromEnv,
  resolveBridgeSocket,
} from '@squad/shared-config';
import { integerEnv, runWorker } from '@squad/worker-kit';
import {
  createScheduledTaskDeps,
  createSeasonFinalizeDeps,
  createStaleListFetchDeps,
  pruneScheduledTaskRuns,
} from './deps.js';
import { runScheduledTaskTick } from './scheduled-task-tick.js';
import { runSeasonFinalizeTick } from './season-finalize-tick.js';
import { runStaleListFetchTick } from './stale-list-fetch-tick.js';
import { createSubTickRunner } from './sub-ticks.js';

const TICK_INTERVAL_MS = intervalMsFromEnv(process.env.SCHEDULER_INTERVAL_MS, 30_000);

const STALE_LIST_FETCH_INTERVAL_MS = 5 * 60_000;
const RUN_PRUNE_INTERVAL_MS = 60 * 60_000;
const DEFAULT_RUN_RETENTION_DAYS = 30;

/**
 * `worker-scheduler`: hosts the scheduled task (restart, broadcast), season finalize and stale
 * ban-list fetch ticks (the last one raises the #196 S6 alert at most every five minutes).
 * Broadcasts are queued for worker-rcon; restarts go through the host bridge. Map rotation is
 * not scheduled here: it is edited only as `LayerRotation.cfg` in the config editor (#206).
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
    const socketPath = resolveBridgeSocket(process.env.PANEL_BRIDGE_SOCKET, process.env.NODE_ENV);
    if (socketPath === BRIDGE_SOCKET_DISABLED) {
      log.warn('host bridge disabled: PANEL_BRIDGE_SOCKET is unset outside production');
    }
    const bridge = new BridgeClient({
      socketPath,
      onLog: (message, meta, level) => log[level ?? 'info']({ ...meta }, message),
    });
    const scheduledTaskDeps = createScheduledTaskDeps(db, redis, bridge);
    const seasonFinalizeDeps = createSeasonFinalizeDeps(db, redis);
    const staleListFetchDeps = createStaleListFetchDeps(db);
    let lastStaleListFetchAt = 0;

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

    /** Looks for servers that stopped fetching the ban list, at most every five minutes. */
    async function runStaleListFetchIfDue() {
      const nowMs = Date.now();
      if (nowMs - lastStaleListFetchAt < STALE_LIST_FETCH_INTERVAL_MS) return null;
      lastStaleListFetchAt = nowMs;
      return runStaleListFetchTick({ ...staleListFetchDeps, diag });
    }

    /**
     * Runs every scheduler tick concurrently. A tick that throws or outruns its
     * deadline is logged under its own name and does not hide the others' results
     * or stall the heartbeat; see `createSubTickRunner`.
     */
    async function tick(): Promise<void> {
      const ticks = {
        scheduledTask: async () => {
          const result = await runScheduledTaskTick({ ...scheduledTaskDeps, diag });
          await pruneRunHistoryIfDue();
          return result;
        },
        seasonFinalize: () => runSeasonFinalizeTick({ ...seasonFinalizeDeps, diag }),
        staleListFetch: runStaleListFetchIfDue,
      };
      const results = await runSubTicks(ticks);
      lastTickAt = new Date().toISOString();
      log.info({ results }, 'scheduler tick');
    }

    return {
      heartbeatStatus: () => (lastTickAt ? `running (last tick ${lastTickAt})` : 'starting'),
      // Connect eagerly for the log line and early failure signal, but do NOT die if the bridge
      // is not up: `BridgeClient` dials on demand (`packages/bridge-client/src/client.ts`), so
      // every later call reconnects on its own. Only the scheduled-task tick needs it; refusing
      // to boot took the season-finalize tick down too.
      beforeFirstTick: () =>
        bridge
          .connect()
          .catch((err: Error) => log.warn({ err: err.message }, 'bridge not reachable at startup')),
      ticks: [{ intervalMs: TICK_INTERVAL_MS, run: tick, failureMessage: 'scheduler tick failed' }],
      cleanup: () => bridge.close(),
    };
  },
});
