import {
  createDatabaseClient,
  type DatabaseClient,
  type SessionTimeouts,
  sessionTimeoutParameters,
  WORKER_SESSION_TIMEOUTS,
} from '@squad/db';
import * as schema from '@squad/db/schema';
import { createDiag, type Diag } from '@squad/diag';
import {
  createGracefulShutdownController,
  createProgressGate,
  type LogSource,
  type ProgressGate,
  readSecretEnv,
  type ShutdownSignalTarget,
  startHeartbeat,
} from '@squad/shared-config';
import { drizzle } from 'drizzle-orm/postgres-js';
import type Redis from 'ioredis';
import type { Logger } from 'pino';
import postgres from 'postgres';
import { isMainEntrypoint } from './entrypoint.js';
import { createWorkerLog } from './logger.js';
import { createWorkerRedis } from './redis.js';

/** Re-exported so a worker can pick its session-timeout profile without depending on `@squad/db`. */
export {
  LONG_JOB_SESSION_TIMEOUTS,
  type SessionTimeouts,
  WORKER_SESSION_TIMEOUTS,
} from '@squad/db';

/**
 * Options handed to `postgres()`: four pooled connections, no prepared
 * statements. The session timeouts are added on top (see `PostgresSpec.timeouts`).
 */
const DEFAULT_POSTGRES_OPTIONS: PostgresOptions = { max: 4, prepare: false };

/** How long `sql.end()` waits for in-flight queries during shutdown, in seconds. */
const POSTGRES_END_TIMEOUT_SECONDS = 5;

/** Default {@link TickJob.timeoutMs}: 10 min, enough for a slow database pass or remote call. Long jobs have no session statement timeout (`LONG_JOB_SESSION_TIMEOUTS`). */
const DEFAULT_TICK_TIMEOUT_MS = 10 * 60 * 1000;

const DEFAULT_STALE_AFTER_INTERVALS = 3;

/**
 * Default {@link WorkerSpec.shutdownTickWaitMs}. Stays below the 30 s
 * `stop_grace_period` of the compose files so Docker does not SIGKILL the
 * container while the drain is still within its cap.
 */
const DEFAULT_SHUTDOWN_TICK_WAIT_MS = 20_000;

/** Default {@link RedisSpec.commandTimeoutMs}: a Redis blip fails a tick instead of hanging it. */
const DEFAULT_REDIS_COMMAND_TIMEOUT_MS = 5_000;

/** Rejection of a pass that exceeded {@link TickJob.timeoutMs}. */
export class TickTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`tick timed out after ${timeoutMs} ms`);
    this.name = 'TickTimeoutError';
  }
}

export type PostgresOptions = postgres.Options<Record<string, postgres.PostgresType>>;

export interface PostgresSpec {
  /**
   * `false` (default): an unset `DATABASE_URL` (or `DATABASE_URL_FILE`) is fatal, exit code 1.
   * `true`: the worker runs without a pool and `ctx.sql` is `null`.
   */
  optional?: boolean;
  /** Passed to `postgres()`; defaults to `{ max: 4, prepare: false }`. */
  options?: PostgresOptions;
  /**
   * Session timeouts of every pooled connection, sent as startup parameters
   * (a `connection` entry in `options` still wins); defaults to
   * `WORKER_SESSION_TIMEOUTS`. Long jobs pass `LONG_JOB_SESSION_TIMEOUTS`.
   */
  timeouts?: SessionTimeouts;
  /** Also build a Drizzle client over the pool as `ctx.db`. */
  drizzle?: boolean;
  /**
   * Open the database the way the long-running services do, through `createDatabaseClient`: the
   * pool is sized by `DATABASE_POOL_MAX` (default 16), idle and connect timeouts are set and a
   * superuser connection is warned about. Replaces `options` and implies `drizzle`; `timeouts`
   * still applies.
   */
  service?: boolean;
}

export interface RedisSpec {
  /**
   * `false` (default): an unset `REDIS_URL` (or `REDIS_URL_FILE`) is fatal, exit code 1.
   * `true`: the worker runs without Redis: no heartbeat, a no-op `ctx.diag`,
   * and `ctx.redis` is `null`.
   */
  optional?: boolean;
  /**
   * ioredis `commandTimeout` in milliseconds; defaults to 5 s. A client whose
   * `duplicate()`s run blocking reads (`XREADGROUP ... BLOCK`) needs a value above the
   * longest block, because the duplicates inherit it.
   */
  commandTimeoutMs?: number;
  /**
   * Also copies the worker's log lines into the panel log stream under this source.
   * Applies to the logger the runner creates, so it is ignored when {@link WorkerSpec.log} is set.
   */
  logSource?: LogSource;
}

type SqlOf<P extends PostgresSpec | undefined> = P extends undefined
  ? null
  : P extends { optional: true }
    ? postgres.Sql | null
    : postgres.Sql;

type DbOf<P extends PostgresSpec | undefined> = P extends { drizzle: true } | { service: true }
  ? P extends { optional: true }
    ? DatabaseClient | null
    : DatabaseClient
  : null;

type RedisOf<R extends RedisSpec | undefined> = R extends { optional: true } ? Redis | null : Redis;

export interface WorkerContext<
  P extends PostgresSpec | undefined = undefined,
  R extends RedisSpec | undefined = undefined,
> {
  name: string;
  log: Logger;
  /** Publishes to the panel's diagnostic stream; a no-op when Redis is optional and unset. */
  diag: Diag;
  sql: SqlOf<P>;
  db: DbOf<P>;
  redis: RedisOf<R>;
}

export interface TickJob {
  intervalMs: number;
  /** Runs one pass; a rejection is logged by the runner. The signal aborts on timeout or when shutdown gave up waiting; a pass that ignores it keeps running. */
  run: (signal: AbortSignal) => Promise<void>;
  /**
   * How long a pass may run before the runner stops waiting: emits
   * `<name>.tick_timeout`, logs the overrun and aborts the signal. Defaults to 10 minutes.
   * A pass that ignores the signal still holds the overlap guard, so a hung pass never runs twice concurrently.
   */
  timeoutMs?: number;
  /**
   * The heartbeat stops publishing when no pass has completed for this long.
   * Defaults to `intervalMs × staleAfterIntervals + timeoutMs`.
   */
  staleAfterMs?: number;
  failureMessage: string;
  /**
   * What happens when the interval fires while the previous pass still runs:
   * `'skip'` drops the call silently (default), `{ warn }` drops it and logs
   * the message at `warn` level, `'allow'` lets passes overlap.
   */
  overlap?: 'skip' | 'allow' | { warn: string } | undefined;
  /**
   * What a rejection of the startup pass does: `'fatal'` (default) aborts the
   * worker with exit code 1, `'log'` logs `failureMessage` and carries on.
   */
  firstRunFailure?: 'fatal' | 'log';
  /**
   * `false` skips the startup pass, so the first run happens one interval after the worker is
   * ready; for a sweep that must not touch every server the moment the process boots.
   */
  runAtStartup?: boolean;
}

/** What a {@link LoopJob} receives from the runner. */
export interface LoopControl {
  /** True once shutdown started; the loop must return soon after. */
  shouldStop: () => boolean;
  /**
   * Marks one completed iteration. The heartbeat stops while any loop has not marked progress for
   * {@link LoopJob.staleAfterMs}, so an iteration stuck in a handler lets the key age out.
   */
  markProgress: () => void;
}

/** A long-running loop of a worker, e.g. a stream consumer with a blocking read. */
export interface LoopJob {
  /** Names the loop in the log line written when it dies. */
  name: string;
  /**
   * Runs until `shouldStop()` is true. Returning or throwing before shutdown is fatal: the runner
   * logs it and exits with code 1, so the container restarts instead of heartbeating without a
   * consumer.
   */
  run: (control: LoopControl) => Promise<void>;
  /**
   * Longest silence between `markProgress` calls before the heartbeat stops. Unset leaves the
   * loop out of the heartbeat gate, for a loop that waits far longer than a pass is allowed to
   * (a status refresh every ten minutes) or has nothing to report.
   */
  staleAfterMs?: number;
  /** Called at shutdown, before the loop is awaited, to end a blocked read at once. */
  stop?: () => void | Promise<void>;
}

export interface WorkerPlan {
  ticks: TickJob[];
  /** Long-running loops, started after the startup passes and awaited at shutdown. */
  loops?: LoopJob[];
  /**
   * Status published with each heartbeat, for a worker whose status reads what `setup` built;
   * overrides {@link WorkerSpec.heartbeatStatus} once `setup` has returned. Defaults to `running`.
   */
  heartbeatStatus?: string | (() => string);
  /** Extra heartbeat gate: while it returns `false` the heartbeat stops, like a stale pass. */
  healthy?: () => boolean;
  /**
   * Closes what the plan opened. Runs at shutdown after the loops ended and the passes drained,
   * before the stopped event and before Postgres and Redis are closed.
   */
  cleanup?: () => Promise<void>;
  /** Payload of the `<name>.started` diag event; defaults to `{ pid }`. */
  startedPayload?: Record<string, unknown>;
  /** Runs after the started event and before the first pass, e.g. a one-shot backfill. */
  beforeFirstTick?: () => Promise<void>;
}

export interface WorkerSpec<
  P extends PostgresSpec | undefined = undefined,
  R extends RedisSpec | undefined = undefined,
> {
  /**
   * The worker name without the `worker-` prefix. It becomes the heartbeat key
   * `worker:heartbeat:<name>`, the diag component `worker-<name>` and, with
   * dashes turned into underscores, the diag kind prefix (`role_expirer.started`).
   */
  name: string;
  /**
   * Defaults to {@link createWorkerLog}, which also copies the lines into the panel log
   * stream when {@link RedisSpec.logSource} is set.
   */
  log?: Logger;
  entrypoint: string;
  postgres?: P;
  redis?: R;
  /** Multiplier of `intervalMs` in the default {@link TickJob.staleAfterMs}; defaults to 3. */
  staleAfterIntervals?: number;
  /**
   * Upper bound, in milliseconds, on how long shutdown waits for in-flight
   * passes and for the loops to return (both waits run side by side) before
   * aborting the passes' signals and closing Postgres and Redis anyway.
   * Defaults to 20 s; keep it below the container's `stop_grace_period`.
   */
  shutdownTickWaitMs?: number;
  /**
   * Upper bound, in milliseconds, on the whole shutdown: when it runs longer the process exits
   * with code 0 anyway. Unset means no watchdog; the container's `stop_grace_period` then decides.
   */
  shutdownWatchdogMs?: number;
  /** Status published with each heartbeat; a {@link WorkerPlan.heartbeatStatus} overrides it. */
  heartbeatStatus?: string | (() => string);
  lifecycleDiag?: boolean;
  /**
   * Builds the worker's passes from the opened resources. Runs synchronously,
   * before the shutdown handlers exist: keep slow work in
   * {@link WorkerPlan.beforeFirstTick}, where a signal is remembered rather
   * than killing the process.
   */
  setup: (ctx: WorkerContext<P, R>) => WorkerPlan;
}

export interface WorkerRuntime {
  env: NodeJS.ProcessEnv;
  /** Ends the process; must not return in production. */
  exit: (code: number) => void;
  createRedis: (url: string, log: Logger, commandTimeoutMs: number) => Redis;
  createPostgres: (url: string, options: PostgresOptions) => postgres.Sql;
  createDatabase: (sql: postgres.Sql) => DatabaseClient;
  createServiceDatabase: (url: string, timeouts: SessionTimeouts) => DatabaseClient;
  signalTarget?: ShutdownSignalTarget;
}

const defaultRuntime: WorkerRuntime = {
  env: process.env,
  exit: (code) => process.exit(code),
  createRedis: (url, log, commandTimeoutMs) =>
    createWorkerRedis(url, { commandTimeout: commandTimeoutMs, log }),
  createPostgres: (url, options) => postgres(url, options),
  createDatabase: (sql): DatabaseClient => drizzle(sql, { schema }),
  createServiceDatabase: (url, timeouts) => createDatabaseClient(url, { timeouts }),
};

/**
 * Starts a worker when its module is the entry script, and does nothing when
 * the module is merely imported (by a test, for its exports).
 *
 * A startup failure is logged as `fatal` and exits with code 1.
 *
 * @param spec - The worker definition; see {@link WorkerSpec}.
 */
export function runWorker<
  const P extends PostgresSpec | undefined = undefined,
  const R extends RedisSpec | undefined = undefined,
>(spec: WorkerSpec<P, R>): void {
  if (!isMainEntrypoint(spec.entrypoint)) return;
  startWorker(spec).catch((err) => {
    (spec.log ?? createWorkerLog(spec.name)).fatal({ err: (err as Error).message }, 'fatal');
    defaultRuntime.exit(1);
  });
}

/**
 * Opens the worker's resources, then runs its lifecycle:
 *
 * 1. connect Postgres, then Redis; a missing required URL is logged as
 *    `fatal` (`<VAR> is required`) and exits with code 1;
 * 2. start the heartbeat and create the diag emitter;
 * 3. call `spec.setup`;
 * 4. install the SIGINT/SIGTERM handlers, which clear the intervals, emit
 *    `<name>.stopped`, stop the heartbeat, close Postgres and quit Redis;
 * 5. emit `<name>.started`, run `beforeFirstTick`, run every pass once in
 *    order, and mark the worker ready (a signal received up to here runs the
 *    shutdown now and the intervals are never armed);
 * 6. arm one interval per pass.
 *
 * Exported for tests and for workers that supply their own entry check; use
 * {@link runWorker} in worker entry files.
 *
 * @param spec - The worker definition.
 * @param runtime - Overrides for the process-level collaborators.
 * @throws Whatever `spec.setup`, a diag emit or a startup pass with
 *   `firstRunFailure: 'fatal'` throws; an `Error` when `DATABASE_URL` or `REDIS_URL` is set both
 *   directly and as `<NAME>_FILE`, or that file is unreadable (see {@link readSecretEnv}); and an
 *   `Error` after `runtime.exit` has been asked to end the process over a missing environment
 *   variable.
 */
export async function startWorker<
  const P extends PostgresSpec | undefined = undefined,
  const R extends RedisSpec | undefined = undefined,
>(spec: WorkerSpec<P, R>, runtime: Partial<WorkerRuntime> = {}): Promise<void> {
  const rt: WorkerRuntime = { ...defaultRuntime, ...runtime };
  const { name } = spec;
  // Reports startup failures and Redis connection errors; a Redis outage cannot take log lines anyway.
  const startupLog = spec.log ?? createWorkerLog(name);
  const component = `worker-${name}`;
  const kindPrefix = name.replaceAll('-', '_');
  const lifecycleDiag = spec.lifecycleDiag ?? true;

  const failMissing = (variable: string): never => {
    startupLog.fatal(`${variable} is required`);
    rt.exit(1);
    throw new Error(`${variable} is required`);
  };

  let sql: postgres.Sql | null = null;
  let db: DatabaseClient | null = null;
  if (spec.postgres) {
    const url = readSecretEnv('DATABASE_URL', rt.env);
    const timeouts = spec.postgres.timeouts ?? WORKER_SESSION_TIMEOUTS;
    if (!url) {
      if (!spec.postgres.optional) failMissing('DATABASE_URL');
    } else if (spec.postgres.service) {
      db = rt.createServiceDatabase(url, timeouts);
      sql = db.$client;
    } else {
      const options = spec.postgres.options ?? DEFAULT_POSTGRES_OPTIONS;
      sql = rt.createPostgres(url, {
        ...options,
        connection: { ...sessionTimeoutParameters(timeouts), ...options.connection },
      });
      if (spec.postgres.drizzle) db = rt.createDatabase(sql);
    }
  }

  let redis: Redis | null = null;
  const redisUrl = readSecretEnv('REDIS_URL', rt.env);
  if (redisUrl) {
    redis = rt.createRedis(
      redisUrl,
      startupLog,
      spec.redis?.commandTimeoutMs ?? DEFAULT_REDIS_COMMAND_TIMEOUT_MS,
    );
  } else if (!spec.redis?.optional) failMissing('REDIS_URL');
  const logSource = spec.redis?.logSource;
  const log =
    spec.log ??
    (redis && logSource ? createWorkerLog(name, { redis, source: logSource }) : startupLog);

  let planStatus: WorkerPlan['heartbeatStatus'];
  let isTickLoopStale: () => boolean = () => false;
  const stopHeartbeat = redis
    ? startHeartbeat({
        redis,
        name,
        shouldPublish: () => !isTickLoopStale(),
        statusFn: () => {
          const status = planStatus ?? spec.heartbeatStatus;
          return typeof status === 'function' ? status() : (status ?? 'running');
        },
        onError: (err) => log.warn({ err: err.message }, 'heartbeat publish failed'),
      })
    : () => {};
  const diag: Diag = redis ? createDiag({ redis, log }) : { async emit() {} };

  // The conditional context types follow `spec.postgres` / `spec.redis`, which
  // the compiler cannot narrow from these runtime values.
  const plan = spec.setup({ name, log, diag, sql, db, redis } as unknown as WorkerContext<P, R>);
  planStatus = plan.heartbeatStatus;

  const timers: NodeJS.Timeout[] = [];
  const inFlight = new Set<{ pass: Promise<void>; abort: () => void }>();
  const shutdownTickWaitMs = spec.shutdownTickWaitMs ?? DEFAULT_SHUTDOWN_TICK_WAIT_MS;
  const loops: RunningLoop[] = [];
  let stopping = false;
  const shutdown = createGracefulShutdownController({
    cleanup: async (sig) => {
      log.info({ sig }, 'shutdown');
      const watchdog = spec.shutdownWatchdogMs
        ? setTimeout(() => {
            log.warn('graceful shutdown timed out; forcing exit');
            rt.exit(0);
          }, spec.shutdownWatchdogMs)
        : undefined;
      watchdog?.unref();
      stopping = true;
      for (const timer of timers) clearInterval(timer);
      for (const { job } of loops) await job.stop?.();
      await Promise.all([drainInFlightPasses(), waitForLoops()]);
      await plan.cleanup?.();
      if (lifecycleDiag) {
        await diag.emit({
          component,
          kind: `${kindPrefix}.stopped`,
          severity: 'info',
          message: `${name} received ${sig}`,
          payload: { sig },
        });
      }
      stopHeartbeat();
      await sql?.end({ timeout: POSTGRES_END_TIMEOUT_SECONDS });
      await redis?.quit().catch(() => undefined);
      clearTimeout(watchdog);
    },
    onError: (err) => log.error({ err: err.message }, 'shutdown failed'),
    exit: rt.exit,
    signalTarget: rt.signalTarget,
  });

  if (lifecycleDiag) {
    await diag.emit({
      component,
      kind: `${kindPrefix}.started`,
      severity: 'info',
      message: `${name} started`,
      payload: plan.startedPayload ?? { pid: process.pid },
    });
  }
  await plan.beforeFirstTick?.();

  const passes = plan.ticks.map((job) => {
    const timeoutMs = job.timeoutMs ?? DEFAULT_TICK_TIMEOUT_MS;
    const staleAfterMs =
      job.staleAfterMs ??
      job.intervalMs * (spec.staleAfterIntervals ?? DEFAULT_STALE_AFTER_INTERVALS) + timeoutMs;
    const record = { job, staleAfterMs, lastCompletedAt: 0 };
    // The runner stamps `lastCompletedAt` on this same object, so `run` is
    // attached to it rather than building a copy.
    return Object.assign(record, { run: createPassRunner(record, timeoutMs) });
  });

  for (const pass of passes) {
    if (pass.job.runAtStartup === false) continue;
    if (pass.job.firstRunFailure === 'log') {
      await pass
        .run()
        .catch((err) => log.error({ err: (err as Error).message }, pass.job.failureMessage));
    } else {
      await pass.run();
    }
  }
  await shutdown.markReady();
  if (shutdown.isShutdownRequested()) return;

  for (const pass of passes) pass.lastCompletedAt = Date.now();
  for (const job of plan.loops ?? []) loops.push(startLoop(job));
  isTickLoopStale = () => {
    const now = Date.now();
    return (
      passes.some((pass) => now - pass.lastCompletedAt > pass.staleAfterMs) ||
      loops.some(({ gate }) => gate && !gate.shouldPublish()) ||
      plan.healthy?.() === false
    );
  };
  for (const pass of passes) {
    timers.push(
      setInterval(() => {
        pass
          .run()
          .catch((err) => log.error({ err: (err as Error).message }, pass.job.failureMessage));
      }, pass.job.intervalMs),
    );
  }

  /**
   * Starts one loop of the plan. A loop that settles before shutdown is dead, and the heartbeat
   * alone would keep reporting the worker healthy, so the process exits and the container restarts.
   */
  function startLoop(job: LoopJob): RunningLoop {
    const gate =
      job.staleAfterMs === undefined
        ? null
        : createProgressGate({ staleAfterMs: job.staleAfterMs });
    const finished = job
      .run({ shouldStop: () => stopping, markProgress: gate?.markProgress ?? noop })
      .then(
        () => {
          if (stopping) return;
          log.fatal({ loop: job.name }, 'loop exited unexpectedly; exiting so the worker restarts');
          rt.exit(1);
        },
        (err: unknown) => {
          const detail = { loop: job.name, err: (err as Error).message };
          if (stopping) return log.error(detail, 'loop failed during shutdown');
          log.fatal(detail, 'loop crashed; exiting so the worker restarts');
          rt.exit(1);
        },
      );
    return { job, gate, finished };
  }

  /**
   * Builds the callable that runs one pass of `job` under its overlap policy and timeout.
   * The pass stays in `inFlight` until the real promise settles, so shutdown can wait for it
   * and the overlap guard stays held for a pass that ignores its signal.
   */
  function createPassRunner(
    record: { job: TickJob; lastCompletedAt: number },
    timeoutMs: number,
  ): () => Promise<void> {
    const { job } = record;
    const overlap = job.overlap ?? 'skip';
    let running = false;
    let overruns = 0;

    return async () => {
      if (running && overlap !== 'allow') {
        if (typeof overlap === 'object') log.warn(overlap.warn);
        return;
      }
      const controller = new AbortController();
      running = true;
      const real = job.run(controller.signal);
      const entry = { pass: real.then(noop, noop), abort: () => controller.abort() };
      inFlight.add(entry);
      // Counts a late completion too: a pass that outlived its timeout and then
      // finished proves the loop is alive again.
      real.then(() => {
        record.lastCompletedAt = Date.now();
      }, noop);
      void entry.pass.then(() => {
        inFlight.delete(entry);
        running = false;
      });

      let timer: NodeJS.Timeout | undefined;
      const timedOut = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new TickTimeoutError(timeoutMs)), timeoutMs);
      });
      try {
        await Promise.race([real, timedOut]);
      } catch (err) {
        if (err instanceof TickTimeoutError) {
          overruns += 1;
          controller.abort();
          real.catch((lateErr) =>
            log.warn({ err: (lateErr as Error).message }, `${job.failureMessage} (after timeout)`),
          );
          await emitTickTimeout(job, timeoutMs, overruns);
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    };
  }

  /** Emits `<name>.tick_timeout`; a failing emit must not mask the timeout. */
  async function emitTickTimeout(job: TickJob, timeoutMs: number, overruns: number): Promise<void> {
    await diag
      .emit({
        component,
        kind: `${kindPrefix}.tick_timeout`,
        severity: 'warn',
        message: `${name} pass exceeded ${timeoutMs} ms: ${job.failureMessage}`,
        payload: { timeoutMs, overruns, intervalMs: job.intervalMs },
      })
      .catch((err) => log.warn({ err: (err as Error).message }, 'tick_timeout diag failed'));
  }

  /**
   * Waits for the loops to return after their stop request, at most `shutdownTickWaitMs`. A loop
   * stuck in a handler or a Redis call would otherwise hold the shutdown until Docker's SIGKILL,
   * skipping the cleanup, the stopped event and the closing of Postgres and Redis.
   */
  async function waitForLoops(): Promise<void> {
    let capTimer: NodeJS.Timeout | undefined;
    const capped = new Promise<'capped'>((resolve) => {
      capTimer = setTimeout(() => resolve('capped'), shutdownTickWaitMs);
    });
    const returned = Promise.all(loops.map(({ finished }) => finished)).then(() => 'returned');
    const outcome = await Promise.race([returned, capped]);
    clearTimeout(capTimer);
    if (outcome === 'returned') return;
    log.warn(
      { waitedMs: shutdownTickWaitMs, loops: loops.map(({ job }) => job.name) },
      'shutdown gave up waiting for loops',
    );
  }

  /** Waits for in-flight passes, at most `shutdownTickWaitMs`, then aborts the rest so the process exits before Docker's SIGKILL. */
  async function drainInFlightPasses(): Promise<void> {
    if (inFlight.size === 0) return;
    let capTimer: NodeJS.Timeout | undefined;
    const capped = new Promise<'capped'>((resolve) => {
      capTimer = setTimeout(() => resolve('capped'), shutdownTickWaitMs);
    });
    const drained = Promise.all([...inFlight].map((entry) => entry.pass)).then(() => 'drained');
    const outcome = await Promise.race([drained, capped]);
    clearTimeout(capTimer);
    if (outcome === 'drained') return;
    log.warn(
      { waitedMs: shutdownTickWaitMs, passes: inFlight.size },
      'shutdown gave up waiting for in-flight passes',
    );
    for (const entry of inFlight) entry.abort();
  }
}

/** A started {@link LoopJob} with its progress gate and the promise that settles when it ends. */
interface RunningLoop {
  job: LoopJob;
  gate: ProgressGate | null;
  finished: Promise<void>;
}

const noop = (): void => undefined;
