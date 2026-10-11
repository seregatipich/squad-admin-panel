import {
  type DatabaseClient,
  type SessionTimeouts,
  sessionTimeoutParameters,
  WORKER_SESSION_TIMEOUTS,
} from '@squad/db';
import * as schema from '@squad/db/schema';
import { createDiag, type Diag } from '@squad/diag';
import {
  createGracefulShutdownController,
  type ShutdownSignalTarget,
  startHeartbeat,
} from '@squad/shared-config';
import { drizzle } from 'drizzle-orm/postgres-js';
import Redis from 'ioredis';
import type { Logger } from 'pino';
import postgres from 'postgres';
import { isMainEntrypoint } from './entrypoint.js';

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

/** Default {@link TickJob.timeoutMs}: matches the 10 min statement timeout of long jobs, with headroom for a slow remote call. */
const DEFAULT_TICK_TIMEOUT_MS = 10 * 60 * 1000;

/** Default {@link WorkerSpec.staleAfterIntervals}. */
const DEFAULT_STALE_AFTER_INTERVALS = 3;

/**
 * Default {@link WorkerSpec.shutdownTickWaitMs}. Stays below the 30 s
 * `stop_grace_period` of the compose files so Docker does not SIGKILL the
 * container while the drain is still within its cap.
 */
const DEFAULT_SHUTDOWN_TICK_WAIT_MS = 20_000;

/** `commandTimeout` of the default Redis client: a Redis blip fails a tick instead of hanging it. */
const REDIS_COMMAND_TIMEOUT_MS = 5_000;

/** Rejection of a pass that exceeded {@link TickJob.timeoutMs}. */
export class TickTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`tick timed out after ${timeoutMs} ms`);
    this.name = 'TickTimeoutError';
  }
}

export type PostgresOptions = postgres.Options<Record<string, postgres.PostgresType>>;

/** What a worker needs from Postgres. */
export interface PostgresSpec {
  /**
   * `false` (default): an unset `DATABASE_URL` is fatal, exit code 1.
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
}

/** What a worker needs from Redis. */
export interface RedisSpec {
  /**
   * `false` (default): an unset `REDIS_URL` is fatal, exit code 1.
   * `true`: the worker runs without Redis: no heartbeat, a no-op `ctx.diag`,
   * and `ctx.redis` is `null`.
   */
  optional?: boolean;
}

type SqlOf<P extends PostgresSpec | undefined> = P extends undefined
  ? null
  : P extends { optional: true }
    ? postgres.Sql | null
    : postgres.Sql;

type DbOf<P extends PostgresSpec | undefined> = P extends { drizzle: true }
  ? P extends { optional: true }
    ? DatabaseClient | null
    : DatabaseClient
  : null;

type RedisOf<R extends RedisSpec | undefined> = R extends { optional: true } ? Redis | null : Redis;

/** The resources {@link runWorker} opened, handed to {@link WorkerSpec.setup}. */
export interface WorkerContext<
  P extends PostgresSpec | undefined = undefined,
  R extends RedisSpec | undefined = undefined,
> {
  /** The worker name, without the `worker-` prefix. */
  name: string;
  log: Logger;
  /** Publishes to the panel's diagnostic stream; a no-op when Redis is optional and unset. */
  diag: Diag;
  sql: SqlOf<P>;
  db: DbOf<P>;
  redis: RedisOf<R>;
}

/** One recurring pass of a worker. */
export interface TickJob {
  intervalMs: number;
  /**
   * Runs one pass. A rejection is logged by the runner (see `failureMessage`).
   * The signal aborts when the pass exceeds `timeoutMs` or when a shutdown
   * gave up waiting for it; a pass that honours it stops early, one that
   * ignores it keeps running (the runner never kills the process).
   */
  run: (signal: AbortSignal) => Promise<void>;
  /**
   * How long a pass may run before the runner abandons waiting for it: the
   * `<name>.tick_timeout` diag event is emitted, the overrun is logged with
   * `failureMessage` and the signal is aborted. Defaults to 10 minutes.
   * A pass that ignores the signal still holds the overlap guard until it
   * settles, so a hung pass is never run twice concurrently.
   */
  timeoutMs?: number;
  /**
   * The heartbeat stops publishing when no pass of this job has completed for
   * this long (the key then ages out and the API reports the worker as
   * behind, then lost). Defaults to `intervalMs × staleAfterIntervals +
   * timeoutMs`, so a pass that is merely slow is not reported stale.
   */
  staleAfterMs?: number;
  /** Logged at `error` level, with `{ err }`, when a pass rejects. */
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
}

/** What {@link WorkerSpec.setup} returns. */
export interface WorkerPlan {
  /** Passes to run once at startup, in order, then repeat on their intervals. */
  ticks: TickJob[];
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
  /** The module-level logger from `createWorkerLog`, shared with the worker's own code. */
  log: Logger;
  /** The worker's `import.meta.url`; {@link runWorker} only starts when it is the entry script. */
  entrypoint: string;
  postgres?: P;
  redis?: R;
  /** Multiplier of `intervalMs` in the default {@link TickJob.staleAfterMs}; defaults to 3. */
  staleAfterIntervals?: number;
  /**
   * Upper bound, in milliseconds, on how long shutdown waits for in-flight
   * passes before aborting their signals and closing Postgres and Redis anyway.
   * Defaults to 20 s; keep it below the container's `stop_grace_period`.
   */
  shutdownTickWaitMs?: number;
  /** Heartbeat status text, or a function evaluated on every beat; defaults to `'running'`. */
  heartbeatStatus?: string | (() => string);
  /** Emit `<name>.started` and `<name>.stopped` diag events; defaults to `true`. */
  lifecycleDiag?: boolean;
  /**
   * Builds the worker's passes from the opened resources. Runs synchronously,
   * before the shutdown handlers exist: keep slow work in
   * {@link WorkerPlan.beforeFirstTick}, where a signal is remembered rather
   * than killing the process.
   */
  setup: (ctx: WorkerContext<P, R>) => WorkerPlan;
}

/**
 * Process-level collaborators of {@link startWorker}, replaceable in tests.
 */
export interface WorkerRuntime {
  env: NodeJS.ProcessEnv;
  /** Ends the process; must not return in production. */
  exit: (code: number) => void;
  createRedis: (url: string, log: Logger) => Redis;
  createPostgres: (url: string, options: PostgresOptions) => postgres.Sql;
  createDatabase: (sql: postgres.Sql) => DatabaseClient;
  signalTarget?: ShutdownSignalTarget;
}

const defaultRuntime: WorkerRuntime = {
  env: process.env,
  exit: (code) => process.exit(code),
  createRedis: (url, log) => {
    const redis = new Redis(url, {
      maxRetriesPerRequest: null,
      // Workers on this client never issue blocking reads (XREADGROUP BLOCK);
      // those workers run their own `main()` and a duplicated connection.
      commandTimeout: REDIS_COMMAND_TIMEOUT_MS,
      enableReadyCheck: true,
      retryStrategy: (times: number) => Math.min(2000, 200 * 2 ** Math.min(times, 6)),
    });
    redis.on('error', (err: Error) => log.warn({ err: err.message }, 'redis error (will retry)'));
    redis.on('reconnecting', (delay: number) => log.info({ delay }, 'redis reconnecting'));
    return redis;
  },
  createPostgres: (url, options) => postgres(url, options),
  createDatabase: (sql) => drizzle(sql, { schema }) as DatabaseClient,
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
    spec.log.fatal({ err: (err as Error).message }, 'fatal');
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
 *   `firstRunFailure: 'fatal'` throws, and an `Error` after `runtime.exit` has
 *   been asked to end the process over a missing environment variable.
 */
export async function startWorker<
  const P extends PostgresSpec | undefined = undefined,
  const R extends RedisSpec | undefined = undefined,
>(spec: WorkerSpec<P, R>, runtime: Partial<WorkerRuntime> = {}): Promise<void> {
  const rt: WorkerRuntime = { ...defaultRuntime, ...runtime };
  const { log, name } = spec;
  const component = `worker-${name}`;
  const kindPrefix = name.replaceAll('-', '_');
  const lifecycleDiag = spec.lifecycleDiag ?? true;

  const failMissing = (variable: string): never => {
    log.fatal(`${variable} is required`);
    rt.exit(1);
    throw new Error(`${variable} is required`);
  };

  let sql: postgres.Sql | null = null;
  if (spec.postgres) {
    const url = rt.env.DATABASE_URL;
    if (url) {
      const options = spec.postgres.options ?? DEFAULT_POSTGRES_OPTIONS;
      sql = rt.createPostgres(url, {
        ...options,
        connection: {
          ...sessionTimeoutParameters(spec.postgres.timeouts ?? WORKER_SESSION_TIMEOUTS),
          ...options.connection,
        },
      });
    } else if (!spec.postgres.optional) failMissing('DATABASE_URL');
  }
  const db = sql && spec.postgres?.drizzle ? rt.createDatabase(sql) : null;

  let redis: Redis | null = null;
  const redisUrl = rt.env.REDIS_URL;
  if (redisUrl) redis = rt.createRedis(redisUrl, log);
  else if (!spec.redis?.optional) failMissing('REDIS_URL');

  // Set by the pass runner below once the intervals are armed.
  let isTickLoopStale: () => boolean = () => false;
  const stopHeartbeat = redis
    ? startHeartbeat({
        redis,
        name,
        shouldPublish: () => !isTickLoopStale(),
        statusFn: () =>
          typeof spec.heartbeatStatus === 'function'
            ? spec.heartbeatStatus()
            : (spec.heartbeatStatus ?? 'running'),
        onError: (err) => log.warn({ err: err.message }, 'heartbeat publish failed'),
      })
    : () => {};
  const diag: Diag = redis ? createDiag({ redis, log }) : { async emit() {} };

  // The conditional context types follow `spec.postgres` / `spec.redis`, which
  // the compiler cannot narrow from these runtime values.
  const plan = spec.setup({ name, log, diag, sql, db, redis } as unknown as WorkerContext<P, R>);

  const timers: NodeJS.Timeout[] = [];
  const inFlight = new Set<{ pass: Promise<void>; abort: () => void }>();
  const shutdownTickWaitMs = spec.shutdownTickWaitMs ?? DEFAULT_SHUTDOWN_TICK_WAIT_MS;
  const shutdown = createGracefulShutdownController({
    cleanup: async (sig) => {
      log.info({ sig }, 'shutdown');
      for (const timer of timers) clearInterval(timer);
      await drainInFlightPasses();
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
  isTickLoopStale = () => {
    const now = Date.now();
    return passes.some((pass) => now - pass.lastCompletedAt > pass.staleAfterMs);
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
   * Builds the callable that runs one pass of `job` under its overlap policy
   * and timeout. Records the pass in `inFlight` until the real promise settles,
   * so shutdown can wait for it even after the timeout stopped the runner
   * waiting, and the overlap guard stays held for a pass that ignores its
   * signal. Marks the pass complete (feeding the stale-heartbeat check) when
   * it resolves.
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
   * Waits for in-flight passes, at most `shutdownTickWaitMs`. After the cap the
   * remaining passes are aborted (those that ignore the signal are abandoned)
   * and shutdown carries on so the process exits before Docker's SIGKILL.
   */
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

const noop = (): void => undefined;
