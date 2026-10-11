import { type BridgeClient, BridgeError } from '@squad/bridge-client';
import type { DatabaseClient } from '@squad/db';
import { servers } from '@squad/db/schema';
import type { Diag } from '@squad/diag';
import { and, eq, inArray, isNull, lt } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import fp from 'fastify-plugin';
import type Redis from 'ioredis';
import type { LiveBus } from './live-bus.js';

/**
 * Periodically reconciles `servers.status` against what Docker actually
 * reports via container_inspect_batch (one docker fork for every server due in
 * a tick; a bridge that predates it is served by per-server container_inspect
 * calls, at most {@link INSPECT_CONCURRENCY} at once). Needed because:
 *
 *   - POST /start sets status='starting' but nothing updates it to 'running'
 *     once Squad finishes booting inside the container.
 *   - POST /stop sets status='stopping' but nothing updates it to 'stopped'.
 *   - Docker's `--restart unless-stopped` can resurrect a crashed container
 *     without the panel ever seeing it; status would otherwise go stale.
 *
 * Robustness invariants the production incident "сервер завис в Остановка"
 * forced into the design:
 *   - Bridge errors must NOT permanently mask a container's real state. We
 *     count consecutive failures per server and escalate the log line so a
 *     wedged reconciler is visible in journald.
 *   - Transient states older than `STUCK_AFTER_MS` are surfaced in
 *     `/api/v1/health/reconciler` so ops can trigger a manual reconcile.
 *   - The first tick fires on ready, not after `INTERVAL_MS`, so a freshly
 *     restarted API can resolve stuck rows immediately.
 */
export const RECONCILE_INTERVAL_MS = 4_000;
/**
 * How often servers in the settled `stopped`/`ready` states are inspected.
 * Only a resurrection by Docker's restart policy or an out-of-band
 * `docker start` changes them, so the 4 s cadence of the converging states
 * would cost a root-owned docker fork per idle server for nothing.
 */
export const SETTLED_POLL_INTERVAL_MS = 30_000;
/** Upper bound on concurrent bridge calls and per-server database writes of one tick. */
export const INSPECT_CONCURRENCY = 6;
/** Names per `container_inspect_batch` call; the bridge accepts at most 64. */
const INSPECT_BATCH_SIZE = 64;
export const STUCK_AFTER_MS = 90_000;
export const TICK_BUDGET_MS = 12_000;
export const STALE_INSTALL_AFTER_MS = 30 * 60_000;
export const CRASH_LOOP_THRESHOLD = 3;
const CRASH_LOOP_WINDOW_MS = 5 * 60_000; // 5 minutes

// Rows in these statuses are owned by docker — the reconciler reads
// container_inspect and writes back the docker-derived state. `installing`
// and `failed` are owned by other components (install-progress, operator)
// and are deliberately NOT in this set: a no-op container would otherwise
// flip a fresh `installing` row to `stopped` and mask a failed install.
export const TRANSIENT_STATES = new Set(['starting', 'stopping', 'running', 'stopped', 'ready']);

// The subset of TRANSIENT_STATES that settled: polled every
// SETTLED_POLL_INTERVAL_MS instead of every RECONCILE_INTERVAL_MS.
export const SETTLED_STATES = new Set(['stopped', 'ready']);

// Statuses the stuck-server health endpoint flags when older than
// STUCK_AFTER_MS. `installing` is special-cased here because the watchdog
// (separate code path) flips it to `failed` after STALE_INSTALL_AFTER_MS,
// but ops still want visibility on rows installing for >90s.
export const STUCK_CANDIDATE_STATES = new Set(['starting', 'stopping', 'installing']);

// Of the rows the tick inspects, the ones Docker has not settled yet.
// `servers_in_transient` in the stats counts these after each tick.
const CONVERGING_STATES = new Set(['starting', 'stopping']);

export interface CrashInfo {
  restart_count: number;
  oom_killed: boolean;
  exit_code: number;
  finished_at: string;
}

export function detectCrash(
  serverId: string,
  inspect: { restart_count: number; oom_killed?: boolean; exit_code: number; finished_at: string },
  knownRestartCounts: Map<string, number>,
): CrashInfo | null {
  const prev = knownRestartCounts.get(serverId);
  knownRestartCounts.set(serverId, inspect.restart_count);
  if (prev === undefined) return null; // first observation sets baseline
  if (inspect.restart_count <= prev) return null; // no new restart
  return {
    restart_count: inspect.restart_count,
    oom_killed: inspect.oom_killed ?? false,
    exit_code: inspect.exit_code,
    finished_at: inspect.finished_at,
  };
}

export function mapState(
  dockerState: string,
  running: boolean,
): { status: string | null; known: boolean } {
  if (running) return { status: 'running', known: true };
  const s = dockerState.trim().toLowerCase();
  switch (s) {
    case 'running':
      return { status: 'running', known: true };
    case 'restarting':
    case 'created':
      return { status: 'starting', known: true };
    case 'removing':
    case 'paused':
      return { status: 'stopping', known: true };
    case 'exited':
    case 'dead':
    case 'not_found':
      return { status: 'stopped', known: true };
    default:
      return { status: null, known: false };
  }
}

interface ReconcilerStats {
  last_tick_at: string | null;
  last_tick_duration_ms: number | null;
  last_tick_servers_inspected: number;
  last_tick_budget_exceeded: boolean;
  consecutive_tick_errors: number;
  /** Rows the last tick left in `starting`/`stopping`, i.e. still converging. */
  servers_in_transient: number;
  stuck_servers: Array<{ id: string; status: string; updated_at: string; age_ms: number }>;
  stale_installs_failed: number;
  bridge_failures_by_server: Record<string, number>;
}

type ReconcileOnce = (serverId: string) => Promise<{
  inspected_state: string;
  inspected_running: boolean;
  previous_status: string;
  new_status: string;
  changed: boolean;
} | null>;

declare module 'fastify' {
  interface FastifyInstance {
    statusReconciler: {
      stats: () => Promise<ReconcilerStats>;
      reconcileOnce: ReconcileOnce;
      tickNow: () => Promise<void>;
    };
  }
}

interface TickDeps {
  db: DatabaseClient;
  bridge: Pick<BridgeClient, 'containerInspect' | 'containerInspectBatch'>;
  liveBus?: LiveBus;
  log: Pick<FastifyBaseLogger, 'info' | 'warn' | 'error' | 'debug'>;
  redis: Pick<Redis, 'get' | 'zadd' | 'zremrangebyscore' | 'zrangebyscore'>;
  diag: Pick<Diag, 'emit'>;
  bridgeFailures: Map<string, number>;
  knownRestartCounts: Map<string, number>;
  /** Status each server was left in by this tick, when the tick changed it. */
  settledStatus?: Map<string, string>;
  state: {
    lastTickAt: number | null;
    lastTickDurationMs: number | null;
    lastInspected: number;
    lastConverging: number;
    lastBudgetExceeded: boolean;
    staleInstallsFailed: number;
  };
}

type InspectResult = Awaited<ReturnType<BridgeClient['containerInspect']>>;

/** What the bridge answered for one server: the inspect result or the error that replaced it. */
type InspectOutcome = { ok: true; res: InspectResult } | { ok: false; err: unknown };

/** Runs `fn` over `items` with at most `limit` calls in flight; `fn` must not reject. */
async function forEachWithLimit<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const item = items[next++] as T;
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/**
 * Inspects the containers of `rows`: one `container_inspect_batch` call per
 * {@link INSPECT_BATCH_SIZE} servers. A bridge that does not know the method
 * (it answers `invalid_args`) is served by per-server `container_inspect`
 * calls instead, at most {@link INSPECT_CONCURRENCY} at once. A failed call
 * becomes an error outcome for the servers it covered.
 */
async function inspectRows(
  bridge: Pick<BridgeClient, 'containerInspect' | 'containerInspectBatch'>,
  rows: ReadonlyArray<{ id: string }>,
): Promise<Map<string, InspectOutcome>> {
  const outcomes = new Map<string, InspectOutcome>();
  const inspectOne = async (row: { id: string }): Promise<void> => {
    try {
      outcomes.set(row.id, {
        ok: true,
        res: await bridge.containerInspect({ name: `squad-${row.id}` }),
      });
    } catch (err) {
      outcomes.set(row.id, { ok: false, err });
    }
  };
  const batches: Array<ReadonlyArray<{ id: string }>> = [];
  for (let offset = 0; offset < rows.length; offset += INSPECT_BATCH_SIZE) {
    batches.push(rows.slice(offset, offset + INSPECT_BATCH_SIZE));
  }
  await forEachWithLimit(batches, INSPECT_CONCURRENCY, async (batch) => {
    try {
      const { containers } = await bridge.containerInspectBatch({
        names: batch.map((row) => `squad-${row.id}`),
      });
      // The bridge answers one entry per requested name, in request order.
      for (const [index, row] of batch.entries()) {
        const res = containers[index];
        outcomes.set(
          row.id,
          res
            ? { ok: true, res }
            : { ok: false, err: new Error('container_inspect_batch omitted the container') },
        );
      }
    } catch (err) {
      if (err instanceof BridgeError && err.code === 'invalid_args') {
        await forEachWithLimit(batch, INSPECT_CONCURRENCY, inspectOne);
        return;
      }
      for (const row of batch) outcomes.set(row.id, { ok: false, err });
    }
  });
  return outcomes;
}

async function reconcileServer(
  deps: TickDeps,
  row: { id: string; status: string },
  inspected: InspectOutcome,
): Promise<void> {
  const { db, liveBus, log, bridgeFailures, knownRestartCounts, redis } = deps;
  let res: InspectResult;
  if (inspected.ok) {
    res = inspected.res;
    bridgeFailures.delete(row.id);
  } else {
    const err = inspected.err;
    const next = (bridgeFailures.get(row.id) ?? 0) + 1;
    bridgeFailures.set(row.id, next);
    const message = (err as Error).message;
    if (next === 1) {
      log.debug({ err: message, serverId: row.id }, 'reconciler: inspect failed');
    } else if (next === 5 || next === 30 || next % 60 === 0) {
      log.warn(
        { err: message, serverId: row.id, consecutiveFailures: next },
        'reconciler: inspect persistently failing',
      );
    }
    return;
  }
  const mapped = mapState(res.state, res.running);
  if (!mapped.known) {
    log.warn(
      { serverId: row.id, raw: res.state, running: res.running },
      'reconciler: unknown docker state — leaving DB status untouched',
    );
    return;
  }
  if (!mapped.status) return;
  if (mapped.status !== row.status) {
    // `containerId` is the Docker container id written by the install/start
    // paths; inspect only reports a PID, so the reconciler leaves it alone (#78).
    await db
      .update(servers)
      .set({ status: mapped.status, updatedAt: new Date() })
      .where(eq(servers.id, row.id));
    deps.settledStatus?.set(row.id, mapped.status);
    log.info(
      {
        serverId: row.id,
        from: row.status,
        to: mapped.status,
        raw: res.state,
        running: res.running,
      },
      'reconciler: status updated',
    );
    liveBus?.publish({
      type: 'server.status',
      ts: new Date().toISOString(),
      data: { server_id: row.id, status: mapped.status, source: 'reconciler' },
    });
    if (row.status === 'running' && mapped.status === 'stopped') {
      await emitContainerExitDiag(deps, row.id, res);
    }
  }

  // Crash detection runs on every successful inspect, not only on a status
  // change: Docker's restart policy usually brings a crashed container back
  // between two ticks, so the reconciler sees running → running with a higher
  // restart_count (#37).
  const currentStatus = mapped.status;
  const crashInfo = detectCrash(
    row.id,
    {
      restart_count: res.restart_count,
      oom_killed: res.oom_killed,
      exit_code: res.exit_code,
      finished_at: res.finished_at ?? '',
    },
    knownRestartCounts,
  );
  if (crashInfo) {
    const wasRequested = await redis.get(`stop:requested:${row.id}`);
    if (!wasRequested) {
      log.warn({ serverId: row.id, ...crashInfo }, 'reconciler: crash detected');

      const crashEntry = JSON.stringify({ ...crashInfo, timestamp: new Date().toISOString() });
      await redis.zadd(`crashes:${row.id}`, String(Date.now()), crashEntry);
      await redis.zremrangebyscore(`crashes:${row.id}`, '-inf', String(Date.now() - 86_400_000));

      liveBus?.publish({
        type: 'server.status',
        ts: new Date().toISOString(),
        data: { server_id: row.id, status: currentStatus, source: 'crash_detected' },
      });

      // Check for crash loop
      const crashScores = await redis.zrangebyscore(
        `crashes:${row.id}`,
        String(Date.now() - CRASH_LOOP_WINDOW_MS),
        '+inf',
      );
      if (crashScores.length >= CRASH_LOOP_THRESHOLD) {
        log.error(
          { serverId: row.id, count: crashScores.length },
          'reconciler: crash loop detected',
        );
        await db
          .update(servers)
          .set({ status: 'failed', updatedAt: new Date() })
          .where(eq(servers.id, row.id));
        deps.settledStatus?.set(row.id, 'failed');
        liveBus?.publish({
          type: 'server.status',
          ts: new Date().toISOString(),
          data: { server_id: row.id, status: 'failed', source: 'crash_loop' },
        });
      }
    }
  }
}

async function emitContainerExitDiag(
  deps: TickDeps,
  serverId: string,
  res: Awaited<ReturnType<BridgeClient['containerInspect']>>,
): Promise<void> {
  const { redis, diag, log } = deps;
  let wasRequested = false;
  try {
    wasRequested = (await redis.get(`stop:requested:${serverId}`)) !== null;
  } catch (err) {
    log.warn(
      { err: (err as Error).message, serverId },
      'reconciler: failed to read stop fence; treating exit as unexpected',
    );
  }
  const exitCode = res.exit_code ?? -1;
  const oomKilled = !!res.oom_killed;
  const errorString = res.error ?? '';
  const signal = errorString === '' ? null : errorString;
  await diag.emit({
    component: 'reconciler',
    kind: wasRequested ? 'container.exited' : 'container.unexpected_exit',
    severity: exitCode === 0 ? 'info' : 'error',
    serverId,
    message: `container exited (code=${exitCode}${oomKilled ? ', oom' : ''})`,
    payload: {
      exit_code: exitCode,
      oom_killed: oomKilled,
      signal,
      finished_at: res.finished_at || null,
      started_at: res.started_at || null,
    },
  });
  if (wasRequested) {
    await diag.emit({
      component: 'reconciler',
      kind: 'server.stop.reconciler_confirmed',
      severity: 'info',
      serverId,
      message: 'stop request confirmed by reconciler',
      payload: { exit_code: exitCode },
    });
  }
}

export default fp(async (app) => {
  let timer: NodeJS.Timeout | undefined;
  let inFlight = false;
  /** When the settled (`stopped`/`ready`) rows were last inspected; 0 until the first tick. */
  let lastSettledPollAt = 0;
  let consecutiveTickErrors = 0;
  const bridgeFailures = new Map<string, number>();
  const knownRestartCounts = new Map<string, number>();
  const tickState: TickDeps['state'] = {
    lastTickAt: null,
    lastTickDurationMs: null,
    lastInspected: 0,
    lastConverging: 0,
    lastBudgetExceeded: false,
    staleInstallsFailed: 0,
  };

  function deps(): TickDeps {
    return {
      db: app.db,
      bridge: app.bridge,
      liveBus: app.liveBus,
      log: app.log,
      redis: app.redis,
      diag: app.diag,
      bridgeFailures,
      knownRestartCounts,
      state: tickState,
    };
  }

  async function tick() {
    if (inFlight) return;
    inFlight = true;
    const t0 = Date.now();
    // Set while a tick that ran past its budget still has work in flight; the
    // next tick must not start (and re-inspect the same servers) until it ends.
    let overrun: Promise<unknown> | undefined;
    let budgetTimer: NodeJS.Timeout | undefined;
    try {
      // Settled rows (`stopped`/`ready`) are only due every
      // SETTLED_POLL_INTERVAL_MS; the converging and running ones every tick.
      const includeSettled = t0 - lastSettledPollAt >= SETTLED_POLL_INTERVAL_MS;
      const dueStates = Array.from(TRANSIENT_STATES).filter(
        (state) => includeSettled || !SETTLED_STATES.has(state),
      );
      // Only panel-hosted rows are owned by docker. An external server has no
      // container here: inspecting `squad-<id>` would answer not_found and
      // flip a healthy remote server to `stopped`, dropping it from worker-rcon.
      const rows = await app.db
        .select({ id: servers.id, status: servers.status })
        .from(servers)
        .where(
          and(
            inArray(servers.status, dueStates),
            isNull(servers.deletedAt),
            eq(servers.runtime, 'container'),
          ),
        );
      if (includeSettled) lastSettledPollAt = t0;
      tickState.lastInspected = rows.length;
      // Trim per-server counters for rows that are no longer in a transient
      // state (dropped from the loop) — otherwise the maps grow unbounded
      // across the API process lifetime. Only a tick that covers every
      // transient state knows which rows left them.
      if (includeSettled) {
        const transientIds = new Set(rows.map((r) => r.id));
        for (const id of bridgeFailures.keys()) {
          if (!transientIds.has(id)) bridgeFailures.delete(id);
        }
        for (const id of knownRestartCounts.keys()) {
          if (!transientIds.has(id)) knownRestartCounts.delete(id);
        }
      }
      // One tick budget bounds the bridge work as a whole, so a hung call
      // does not push the report past a useful SLA. Work still running when it
      // fires keeps `inFlight` set (see `overrun`) instead of being re-issued
      // by the next tick.
      let budgetExceeded = false;
      const budget = new Promise<'budget'>((resolve) => {
        budgetTimer = setTimeout(() => {
          budgetExceeded = true;
          resolve('budget');
        }, TICK_BUDGET_MS);
      });
      const settledStatus = new Map<string, string>();
      const work = (async () => {
        try {
          const outcomes = await inspectRows(app.bridge, rows);
          await forEachWithLimit(rows, INSPECT_CONCURRENCY, async (row) => {
            try {
              await reconcileServer(
                { ...deps(), settledStatus },
                row,
                outcomes.get(row.id) as InspectOutcome,
              );
            } catch (err) {
              app.log.warn(
                { err: (err as Error).message, serverId: row.id },
                'reconciler: per-server tick failed',
              );
            }
          });
        } catch (err) {
          app.log.error({ err: (err as Error).message }, 'reconciler: inspect pass failed');
        }
      })();
      await Promise.race([work, budget]);
      tickState.lastBudgetExceeded = budgetExceeded;
      if (budgetExceeded) overrun = work;
      tickState.lastConverging = rows.filter((r) =>
        CONVERGING_STATES.has(settledStatus.get(r.id) ?? r.status),
      ).length;
      if (budgetExceeded) {
        app.log.warn(
          { rows: rows.length, budgetMs: TICK_BUDGET_MS },
          'reconciler: tick budget exceeded — next tick waits for the unfinished work',
        );
      }
      await failStaleInstalls();
      consecutiveTickErrors = 0;
    } catch (err) {
      consecutiveTickErrors++;
      app.log.error(
        { err: (err as Error).message, consecutiveTickErrors },
        'reconciler: tick failed',
      );
    } finally {
      clearTimeout(budgetTimer);
      tickState.lastTickAt = Date.now();
      tickState.lastTickDurationMs = Date.now() - t0;
      if (overrun) {
        void overrun.then(() => {
          inFlight = false;
        });
      } else {
        inFlight = false;
      }
    }
  }

  // Install owners (apps/api/src/routes/server-install.ts) flip 'installing' →
  // 'running'/'failed' inside their own pipeline. If the API process dies
  // mid-install — or the WebSocket caller disconnects without the pipeline
  // catching the exit — the row is stuck on 'installing' forever.
  // The watchdog flips long-stale 'installing' rows to 'failed' so the UI
  // doesn't lie. The threshold is generous (30 min) because depot_update
  // alone takes ~25 min on first install.
  async function failStaleInstalls() {
    const cutoff = new Date(Date.now() - STALE_INSTALL_AFTER_MS);
    const stale = await app.db
      .select({ id: servers.id, updatedAt: servers.updatedAt })
      .from(servers)
      .where(
        and(
          eq(servers.status, 'installing'),
          isNull(servers.deletedAt),
          lt(servers.updatedAt, cutoff),
        ),
      );
    for (const row of stale) {
      const updatedAt = row.updatedAt ?? new Date();
      await app.db
        .update(servers)
        .set({ status: 'failed', updatedAt: new Date() })
        .where(eq(servers.id, row.id));
      tickState.staleInstallsFailed++;
      app.log.warn(
        { serverId: row.id, ageMs: Date.now() - new Date(updatedAt).getTime() },
        "reconciler: stale install flipped 'installing' → 'failed'",
      );
      app.liveBus?.publish({
        type: 'server.status',
        ts: new Date().toISOString(),
        data: { server_id: row.id, status: 'failed', source: 'reconciler' },
      });
    }
  }

  async function reconcileOnce(serverId: string) {
    const row = await app.db.query.servers.findFirst({
      where: and(
        eq(servers.id, serverId),
        isNull(servers.deletedAt),
        eq(servers.runtime, 'container'),
      ),
      columns: { id: true, status: true },
    });
    if (!row) return null;
    let inspected: Awaited<ReturnType<BridgeClient['containerInspect']>>;
    try {
      inspected = await app.bridge.containerInspect({ name: `squad-${serverId}` });
      bridgeFailures.delete(serverId);
    } catch (err) {
      const next = (bridgeFailures.get(serverId) ?? 0) + 1;
      bridgeFailures.set(serverId, next);
      throw err;
    }
    const mapped = mapState(inspected.state, inspected.running);
    if (!mapped.known || !mapped.status) {
      return {
        inspected_state: inspected.state,
        inspected_running: inspected.running,
        previous_status: row.status,
        new_status: row.status,
        changed: false,
      };
    }
    const changed = mapped.status !== row.status;
    if (changed) {
      await app.db
        .update(servers)
        .set({ status: mapped.status, updatedAt: new Date() })
        .where(eq(servers.id, serverId));
      app.liveBus?.publish({
        type: 'server.status',
        ts: new Date().toISOString(),
        data: { server_id: serverId, status: mapped.status, source: 'reconciler' },
      });
      if (row.status === 'running' && mapped.status === 'stopped') {
        await emitContainerExitDiag(deps(), serverId, inspected);
      }
    }
    return {
      inspected_state: inspected.state,
      inspected_running: inspected.running,
      previous_status: row.status,
      new_status: mapped.status,
      changed,
    };
  }

  async function stats(): Promise<ReconcilerStats> {
    const candidates = await app.db
      .select({
        id: servers.id,
        status: servers.status,
        updatedAt: servers.updatedAt,
      })
      .from(servers)
      .where(
        and(
          inArray(servers.status, Array.from(STUCK_CANDIDATE_STATES)),
          isNull(servers.deletedAt),
          eq(servers.runtime, 'container'),
        ),
      );
    const now = Date.now();
    const stuck = candidates
      .map((c) => {
        const updatedAt = c.updatedAt ?? new Date();
        const age = now - new Date(updatedAt).getTime();
        return {
          id: c.id,
          status: c.status,
          updated_at: new Date(updatedAt).toISOString(),
          age_ms: age,
        };
      })
      .filter((c) => c.age_ms >= STUCK_AFTER_MS)
      .sort((a, b) => b.age_ms - a.age_ms);
    return {
      last_tick_at: tickState.lastTickAt ? new Date(tickState.lastTickAt).toISOString() : null,
      last_tick_duration_ms: tickState.lastTickDurationMs,
      last_tick_servers_inspected: tickState.lastInspected,
      last_tick_budget_exceeded: tickState.lastBudgetExceeded,
      consecutive_tick_errors: consecutiveTickErrors,
      servers_in_transient: tickState.lastConverging,
      stuck_servers: stuck,
      stale_installs_failed: tickState.staleInstallsFailed,
      bridge_failures_by_server: Object.fromEntries(bridgeFailures),
    };
  }

  app.decorate('statusReconciler', {
    stats,
    reconcileOnce,
    tickNow: tick,
  });

  app.addHook('onReady', async () => {
    // Surface the boot-time state so an api restart immediately tells
    // operations how many rows the reconciler is about to converge.
    const transientCount = await app.db
      .select({ id: servers.id })
      .from(servers)
      .where(
        and(
          inArray(servers.status, Array.from(TRANSIENT_STATES)),
          isNull(servers.deletedAt),
          eq(servers.runtime, 'container'),
        ),
      );
    app.log.info(
      { rows: transientCount.length, intervalMs: RECONCILE_INTERVAL_MS },
      'reconciler: ready — running initial recovery tick',
    );
    // Run an immediate tick so a fresh process resolves any rows already in
    // a transient state at boot, then schedule the recurring loop.
    void tick().catch((err) =>
      app.log.error({ err: (err as Error).message }, 'reconciler: initial tick'),
    );
    timer = setInterval(() => {
      void tick().catch((err) =>
        app.log.error({ err: (err as Error).message }, 'reconciler: tick'),
      );
    }, RECONCILE_INTERVAL_MS);
  });
  app.addHook('onClose', async () => {
    if (timer) clearInterval(timer);
  });
});
