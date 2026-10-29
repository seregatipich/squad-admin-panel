import {
  pruneCoplayOutsideWindow,
  recentCoplayWindow,
  recentPresenceWindow,
  recomputeCoplayForAllSessions,
  recomputeCoplayWindow,
  recomputeDailyPresence,
  recomputeServerDailyStats,
} from '@squad/db';
import type { Diag } from '@squad/diag';
import { createWorkerLog, LONG_JOB_SESSION_TIMEOUTS, runWorker } from '@squad/worker-kit';
import type postgres from 'postgres';

const log = createWorkerLog('presence-daily');

const COMPONENT = 'worker-presence-daily';
const TICK_INTERVAL_MS = 60 * 60 * 1000;

export interface PresenceTickDeps {
  sql: postgres.Sql;
  diag: Diag;
  now?: Date;
}

export async function runPresenceDailyTick(deps: PresenceTickDeps): Promise<void> {
  const { sql, diag } = deps;
  const now = deps.now ?? new Date();
  const window = recentPresenceWindow(now);
  try {
    const rows = await recomputeDailyPresence(sql, { ...window, now });
    log.info({ ...window, rows }, 'presence daily recompute ok');
    await diag.emit({
      component: COMPONENT,
      kind: 'presence_daily.run_ok',
      severity: 'info',
      message: `recomputed ${window.fromDay}..${window.toDay}`,
      payload: { ...window, rows },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.error({ err: message, ...window }, 'presence daily recompute failed');
    await diag.emit({
      component: COMPONENT,
      kind: 'presence_daily.run_failed',
      severity: 'error',
      message: `recompute failed: ${message}`,
      payload: { ...window },
    });
  }

  // `server_daily_stats` has exactly one writer, and this is it. The rollup shares
  // presence's yesterday+today window because both read the same closed-and-open
  // sessions, and it runs after the presence recompute so a failure there cannot
  // leave the two tables describing different windows.
  try {
    const rows = await recomputeServerDailyStats(sql, { ...window, now });
    log.info({ ...window, rows }, 'server daily stats rollup ok');
    await diag.emit({
      component: COMPONENT,
      kind: 'server_daily_stats.run_ok',
      severity: 'info',
      message: `server daily stats recomputed ${window.fromDay}..${window.toDay}`,
      payload: { ...window, rows },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.error({ err: message, ...window }, 'server daily stats rollup failed');
    await diag.emit({
      component: COMPONENT,
      kind: 'server_daily_stats.run_failed',
      severity: 'error',
      message: `server daily stats recompute failed: ${message}`,
      payload: { ...window },
    });
  }

  const coplayWindow = recentCoplayWindow(now);
  try {
    const rows = await recomputeCoplayWindow(sql, { ...coplayWindow, now });
    log.info({ ...coplayWindow, rows }, 'coplay recompute ok');
    await diag.emit({
      component: COMPONENT,
      kind: 'coplay.run_ok',
      severity: 'info',
      message: `coplay recomputed ${coplayWindow.fromDay}..${coplayWindow.toDay}`,
      payload: { ...coplayWindow, rows },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.error({ err: message, ...coplayWindow }, 'coplay recompute failed');
    await diag.emit({
      component: COMPONENT,
      kind: 'coplay.run_failed',
      severity: 'error',
      message: `coplay recompute failed: ${message}`,
      payload: { ...coplayWindow },
    });
  }

  // Buckets older than the read window are never read again (COPLAY_WINDOW_DAYS).
  try {
    const pruned = await pruneCoplayOutsideWindow(sql, now);
    if (pruned > 0) log.info({ pruned }, 'coplay retention prune ok');
  } catch (err) {
    log.error({ err: err instanceof Error ? err.message : String(err) }, 'coplay prune failed');
  }
}

/**
 * Full rebuild of the co-play graph across every day with session data
 * (ALT-3's "административная команда"). Not part of the regular hourly tick
 * — invoked once at startup when `COPLAY_FULL_REBUILD=1` is set, e.g.:
 * `docker compose run --rm -e COPLAY_FULL_REBUILD=1 worker-presence-daily`.
 * Deletes and rewrites every `player_coplay` bucket inside one transaction,
 * so it should be run one-shot, not by flipping the env var on the
 * long-running service.
 */
export async function runCoplayFullRebuild(deps: PresenceTickDeps): Promise<void> {
  const { sql, diag } = deps;
  const now = deps.now ?? new Date();
  try {
    const rows = await recomputeCoplayForAllSessions(sql, now);
    log.info({ rows }, 'coplay full rebuild ok');
    await diag.emit({
      component: COMPONENT,
      kind: 'coplay.full_rebuild_ok',
      severity: 'info',
      message: `coplay full rebuild wrote ${rows} rows`,
      payload: { rows },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.error({ err: message }, 'coplay full rebuild failed');
    await diag.emit({
      component: COMPONENT,
      kind: 'coplay.full_rebuild_failed',
      severity: 'error',
      message: `coplay full rebuild failed: ${message}`,
      payload: {},
    });
  }
}

runWorker({
  name: 'presence-daily',
  log,
  entrypoint: import.meta.url,
  postgres: { options: { max: 1 }, timeouts: LONG_JOB_SESSION_TIMEOUTS },
  redis: { optional: true },
  heartbeatStatus: 'idle',
  setup: ({ sql, diag }) => ({
    beforeFirstTick: async () => {
      if (process.env.COPLAY_FULL_REBUILD === '1') {
        await runCoplayFullRebuild({ sql, diag });
      }
    },
    ticks: [
      {
        intervalMs: TICK_INTERVAL_MS,
        overlap: 'skip',
        firstRunFailure: 'log',
        failureMessage: 'presence tick failed',
        run: () => runPresenceDailyTick({ sql, diag }),
      },
    ],
  }),
});
