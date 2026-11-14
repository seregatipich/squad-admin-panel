import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DatabaseClient } from '@squad/db';
import { createDiag } from '@squad/diag';
import type Redis from 'ioredis';
import type { Logger } from 'pino';
import type postgres from 'postgres';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LONG_JOB_SESSION_TIMEOUTS,
  type LoopControl,
  type LoopJob,
  runWorker,
  startWorker,
  type TickJob,
  type WorkerPlan,
  type WorkerRuntime,
  type WorkerSpec,
} from '../src/index.js';

// Passes through to the real createDiag; one test swaps in a Diag whose emit rejects.
vi.mock('@squad/diag', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@squad/diag')>();
  return { ...actual, createDiag: vi.fn(actual.createDiag) };
});

const SECOND = 1_000;

function makeLog() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
    debug: vi.fn(),
  };
}

function makeHarness(events: string[] = []) {
  const redis = {
    set: vi.fn().mockResolvedValue('OK'),
    xadd: vi.fn().mockResolvedValue('1-0'),
    quit: vi.fn(async () => {
      events.push('redis.quit');
      return 'OK';
    }),
  };
  const sql = {
    end: vi.fn(async () => {
      events.push('sql.end');
    }),
  };
  const db = { fake: 'db' };
  const signals = new EventEmitter();
  const exit = vi.fn();
  const createPostgres = vi.fn((_url: string, _options: unknown) => sql);
  const createRedis = vi.fn((_url: string, _log: unknown) => redis);
  const createDatabase = vi.fn((_sql: unknown) => db);
  const serviceDb = { fake: 'service-db', $client: sql };
  const createServiceDatabase = vi.fn((_url: string, _timeouts: unknown) => serviceDb);
  const log = makeLog();
  const runtime = {
    env: { DATABASE_URL: 'postgres://db/test', REDIS_URL: 'redis://cache/0' },
    exit,
    createRedis,
    createPostgres,
    createDatabase,
    createServiceDatabase,
    signalTarget: signals as unknown as WorkerRuntime['signalTarget'],
  } as unknown as Partial<WorkerRuntime> & { env: NodeJS.ProcessEnv };

  const diagKinds = (): string[] =>
    redis.xadd.mock.calls.map((call) => {
      const args = call as unknown[];
      return String(args[args.indexOf('kind') + 1]);
    });
  const diagField = (index: number, field: string): string => {
    const args = redis.xadd.mock.calls[index] as unknown[];
    return String(args[args.indexOf(field) + 1]);
  };
  const heartbeatKeys = (): string[] => redis.set.mock.calls.map((call) => String(call[0]));

  return {
    redis,
    sql,
    db,
    signals,
    exit,
    createPostgres,
    createRedis,
    createDatabase,
    createServiceDatabase,
    serviceDb,
    log,
    runtime,
    diagKinds,
    diagField,
    heartbeatKeys,
  };
}

type Harness = ReturnType<typeof makeHarness>;

function makeSpec(
  harness: Harness,
  plan: WorkerPlan,
  overrides: Record<string, unknown> = {},
): WorkerSpec {
  return {
    name: 'role-expirer',
    log: harness.log as unknown as Logger,
    entrypoint: 'file:///unused.js',
    setup: () => plan,
    ...overrides,
  };
}

const tickJob = (overrides: Partial<TickJob> = {}): TickJob => ({
  intervalMs: 10 * SECOND,
  run: vi.fn().mockResolvedValue(undefined),
  failureMessage: 'tick failed',
  ...overrides,
});

/** Lets pending promise chains settle without moving fake time forward. */
async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('startWorker resources', () => {
  it('opens Postgres with the default options and passes sql, db, redis and diag to setup', async () => {
    const h = makeHarness();
    const setup = vi.fn(() => ({ ticks: [] }) satisfies WorkerPlan);
    await startWorker(
      {
        name: 'role-expirer',
        log: h.log as unknown as Logger,
        entrypoint: 'file:///unused.js',
        postgres: { drizzle: true },
        setup,
      },
      h.runtime,
    );

    expect(h.createPostgres).toHaveBeenCalledWith('postgres://db/test', {
      max: 4,
      prepare: false,
      connection: {
        statement_timeout: '600000',
        lock_timeout: '60000',
        idle_in_transaction_session_timeout: '600000',
        client_connection_check_interval: '10000',
      },
    });
    expect(h.createRedis).toHaveBeenCalledWith('redis://cache/0', h.log, 5_000);
    expect(h.createDatabase).toHaveBeenCalledWith(h.sql);
    const ctx = (setup.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(ctx.name).toBe('role-expirer');
    expect(ctx.sql).toBe(h.sql);
    expect(ctx.db).toBe(h.db);
    expect(ctx.redis).toBe(h.redis);
    expect(ctx.log).toBe(h.log);
    expect(typeof (ctx.diag as { emit: unknown }).emit).toBe('function');
  });

  it('forwards custom Postgres options and builds no Drizzle client unless asked', async () => {
    const h = makeHarness();
    const setup = vi.fn(() => ({ ticks: [] }) satisfies WorkerPlan);
    await startWorker(
      {
        name: 'stats',
        log: h.log as unknown as Logger,
        entrypoint: 'file:///unused.js',
        postgres: { options: { max: 1 } },
        setup,
      },
      h.runtime,
    );

    expect(h.createPostgres).toHaveBeenCalledWith('postgres://db/test', {
      max: 1,
      connection: {
        statement_timeout: '600000',
        lock_timeout: '60000',
        idle_in_transaction_session_timeout: '600000',
        client_connection_check_interval: '10000',
      },
    });
    expect(h.createDatabase).not.toHaveBeenCalled();
    expect(((setup.mock.calls[0] as unknown[])[0] as { db: unknown }).db).toBeNull();
  });

  it('applies a long-job timeout profile, and an explicit connection parameter wins', async () => {
    const h = makeHarness();
    await startWorker(
      {
        name: 'event-partition',
        log: h.log as unknown as Logger,
        entrypoint: 'file:///unused.js',
        postgres: {
          options: { max: 1, connection: { lock_timeout: 5000 } },
          timeouts: LONG_JOB_SESSION_TIMEOUTS,
        },
        setup: () => ({ ticks: [] }),
      },
      h.runtime,
    );

    expect(h.createPostgres).toHaveBeenCalledWith('postgres://db/test', {
      max: 1,
      connection: {
        statement_timeout: '0',
        lock_timeout: 5000,
        idle_in_transaction_session_timeout: '600000',
        client_connection_check_interval: '10000',
      },
    });
  });

  it('opens the service database with the worker session timeouts and hands its pool to setup', async () => {
    const h = makeHarness();
    const setup = vi.fn(() => ({ ticks: [] }) satisfies WorkerPlan);
    await startWorker(
      {
        name: 'automation',
        log: h.log as unknown as Logger,
        entrypoint: 'file:///unused.js',
        postgres: { service: true },
        setup,
      },
      h.runtime,
    );

    expect(h.createServiceDatabase).toHaveBeenCalledWith('postgres://db/test', {
      statementTimeoutMs: 600_000,
      lockTimeoutMs: 60_000,
      idleInTransactionSessionTimeoutMs: 600_000,
    });
    expect(h.createPostgres).not.toHaveBeenCalled();
    const ctx = (setup.mock.calls[0] as unknown[])[0] as { sql: unknown; db: unknown };
    expect(ctx.db).toBe(h.serviceDb);
    expect(ctx.sql).toBe(h.sql);
  });

  it('closes the service database pool at shutdown', async () => {
    const h = makeHarness();
    await startWorker(makeSpec(h, { ticks: [] }, { postgres: { service: true } }), h.runtime);

    h.signals.emit('SIGTERM');
    await settle();

    expect(h.sql.end).toHaveBeenCalledWith({ timeout: 5 });
  });

  it('gives setup a null pool when the worker declares no Postgres', async () => {
    const h = makeHarness();
    h.runtime.env = { REDIS_URL: 'redis://cache/0' };
    const setup = vi.fn(() => ({ ticks: [] }) satisfies WorkerPlan);
    await startWorker(
      {
        name: 'audit-archiver',
        log: h.log as unknown as Logger,
        entrypoint: 'file:///unused.js',
        setup,
      },
      h.runtime,
    );

    expect(h.createPostgres).not.toHaveBeenCalled();
    expect(((setup.mock.calls[0] as unknown[])[0] as { sql: unknown }).sql).toBeNull();
  });

  it('logs fatal and exits 1 when a required DATABASE_URL is missing', async () => {
    const h = makeHarness();
    h.runtime.env = { REDIS_URL: 'redis://cache/0' };
    const setup = vi.fn(() => ({ ticks: [] }) satisfies WorkerPlan);

    await expect(
      startWorker(
        {
          name: 'role-expirer',
          log: h.log as unknown as Logger,
          entrypoint: 'file:///unused.js',
          postgres: { drizzle: true },
          setup,
        },
        h.runtime,
      ),
    ).rejects.toThrow('DATABASE_URL is required');

    expect(h.log.fatal).toHaveBeenCalledWith('DATABASE_URL is required');
    expect(h.exit).toHaveBeenCalledWith(1);
    expect(h.createRedis).not.toHaveBeenCalled();
    expect(setup).not.toHaveBeenCalled();
  });

  it('reads DATABASE_URL and REDIS_URL from the files named by their _FILE variables', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'run-worker-secrets-'));
    try {
      const h = makeHarness();
      writeFileSync(path.join(directory, 'database_url'), 'postgres://db/from-file\n');
      writeFileSync(path.join(directory, 'redis_url'), 'redis://cache/from-file\n');
      h.runtime.env = {
        DATABASE_URL_FILE: path.join(directory, 'database_url'),
        REDIS_URL_FILE: path.join(directory, 'redis_url'),
      };

      await startWorker(
        {
          name: 'role-expirer',
          log: h.log as unknown as Logger,
          entrypoint: 'file:///unused.js',
          postgres: { drizzle: true },
          setup: () => ({ ticks: [] }),
        },
        h.runtime,
      );

      expect(h.createPostgres.mock.calls[0]?.[0]).toBe('postgres://db/from-file');
      expect(h.createRedis.mock.calls[0]?.[0]).toBe('redis://cache/from-file');
      expect(Object.keys(h.runtime.env)).toEqual(['DATABASE_URL_FILE', 'REDIS_URL_FILE']);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('treats an empty DATABASE_URL as missing', async () => {
    const h = makeHarness();
    h.runtime.env = { DATABASE_URL: '', REDIS_URL: 'redis://cache/0' };

    await expect(
      startWorker(
        {
          name: 'role-expirer',
          log: h.log as unknown as Logger,
          entrypoint: 'file:///unused.js',
          postgres: {},
          setup: () => ({ ticks: [] }),
        },
        h.runtime,
      ),
    ).rejects.toThrow('DATABASE_URL is required');
    expect(h.exit).toHaveBeenCalledWith(1);
  });

  it('logs fatal and exits 1 when a required REDIS_URL is missing', async () => {
    const h = makeHarness();
    h.runtime.env = { DATABASE_URL: 'postgres://db/test' };

    await expect(
      startWorker(
        {
          name: 'role-expirer',
          log: h.log as unknown as Logger,
          entrypoint: 'file:///unused.js',
          postgres: {},
          setup: () => ({ ticks: [] }),
        },
        h.runtime,
      ),
    ).rejects.toThrow('REDIS_URL is required');

    expect(h.log.fatal).toHaveBeenCalledWith('REDIS_URL is required');
    expect(h.exit).toHaveBeenCalledWith(1);
  });

  it('runs without a pool when optional Postgres has no URL', async () => {
    const h = makeHarness();
    h.runtime.env = { REDIS_URL: 'redis://cache/0' };
    const setup = vi.fn(() => ({ ticks: [] }) satisfies WorkerPlan);

    await startWorker(
      {
        name: 'stats',
        log: h.log as unknown as Logger,
        entrypoint: 'file:///unused.js',
        postgres: { optional: true, drizzle: true },
        setup,
      },
      h.runtime,
    );

    const ctx = (setup.mock.calls[0] as unknown[])[0] as { sql: unknown; db: unknown };
    expect(ctx.sql).toBeNull();
    expect(ctx.db).toBeNull();
    expect(h.exit).not.toHaveBeenCalled();
  });

  it('runs without Redis when it is optional and unset: no heartbeat, no diag traffic', async () => {
    const h = makeHarness();
    h.runtime.env = { DATABASE_URL: 'postgres://db/test' };
    const setup = vi.fn(() => ({ ticks: [] }) satisfies WorkerPlan);

    await startWorker(
      {
        name: 'presence-daily',
        log: h.log as unknown as Logger,
        entrypoint: 'file:///unused.js',
        postgres: {},
        redis: { optional: true },
        setup,
      },
      h.runtime,
    );
    await vi.advanceTimersByTimeAsync(30 * SECOND);

    expect(h.createRedis).not.toHaveBeenCalled();
    expect(h.redis.set).not.toHaveBeenCalled();
    expect(h.redis.xadd).not.toHaveBeenCalled();
    expect(((setup.mock.calls[0] as unknown[])[0] as { redis: unknown }).redis).toBeNull();
    expect(h.exit).not.toHaveBeenCalled();
  });

  it('shuts down cleanly when Redis is optional and unset', async () => {
    const h = makeHarness();
    h.runtime.env = { DATABASE_URL: 'postgres://db/test' };
    await startWorker(
      {
        name: 'presence-daily',
        log: h.log as unknown as Logger,
        entrypoint: 'file:///unused.js',
        postgres: {},
        redis: { optional: true },
        setup: () => ({ ticks: [tickJob()] }),
      },
      h.runtime,
    );

    h.signals.emit('SIGTERM');
    await settle();

    expect(h.sql.end).toHaveBeenCalledWith({ timeout: 5 });
    expect(h.exit).toHaveBeenCalledWith(0);
  });
});

describe('startWorker heartbeat and lifecycle diag', () => {
  it('publishes worker:heartbeat:<name> with the default status', async () => {
    const h = makeHarness();
    await startWorker(makeSpec(h, { ticks: [] }), h.runtime);
    await settle();

    expect(h.heartbeatKeys()).toEqual(['worker:heartbeat:role-expirer']);
    const payload = JSON.parse(String((h.redis.set.mock.calls[0] as unknown[])[1]));
    expect(payload).toMatchObject({ name: 'role-expirer', status: 'running', pid: process.pid });
    expect((h.redis.set.mock.calls[0] as unknown[]).slice(2)).toEqual(['EX', 30]);
  });

  it('publishes a static or computed heartbeat status', async () => {
    const h = makeHarness();
    let status = 'idle';
    await startWorker(makeSpec(h, { ticks: [] }, { heartbeatStatus: () => status }), h.runtime);
    await settle();
    status = 'degraded';
    await vi.advanceTimersByTimeAsync(5 * SECOND);

    const statuses = h.redis.set.mock.calls.map(
      (call) => JSON.parse(String((call as unknown[])[1])).status,
    );
    expect(statuses).toEqual(['idle', 'degraded']);

    const h2 = makeHarness();
    await startWorker(
      makeSpec(h2, { ticks: [] }, { heartbeatStatus: 'archiving off' }),
      h2.runtime,
    );
    await settle();
    expect(JSON.parse(String((h2.redis.set.mock.calls[0] as unknown[])[1])).status).toBe(
      'archiving off',
    );
  });

  it('lets the plan supply a status that reads what setup built', async () => {
    const h = makeHarness();
    let pending = 3;
    await startWorker(
      makeSpec(
        h,
        { ticks: [], heartbeatStatus: () => `pending=${pending}` },
        { heartbeatStatus: 'from the spec' },
      ),
      h.runtime,
    );
    await settle();
    pending = 1;
    await vi.advanceTimersByTimeAsync(5 * SECOND);

    const statuses = h.redis.set.mock.calls.map(
      (call) => JSON.parse(String((call as unknown[])[1])).status,
    );
    expect(statuses).toEqual(['from the spec', 'pending=1']);
  });

  it('logs a failed heartbeat publish instead of crashing', async () => {
    const h = makeHarness();
    h.redis.set.mockRejectedValue(new Error('redis down'));
    await startWorker(makeSpec(h, { ticks: [] }), h.runtime);
    await settle();

    expect(h.log.warn).toHaveBeenCalledWith({ err: 'redis down' }, 'heartbeat publish failed');
  });

  it('emits <snake_name>.started with the pid payload', async () => {
    const h = makeHarness();
    await startWorker(makeSpec(h, { ticks: [] }), h.runtime);

    expect(h.diagKinds()).toEqual(['role_expirer.started']);
    expect(h.diagField(0, 'component')).toBe('worker-role-expirer');
    expect(h.diagField(0, 'severity')).toBe('info');
    expect(h.diagField(0, 'message')).toBe('role-expirer started');
    expect(JSON.parse(h.diagField(0, 'payload'))).toEqual({ pid: process.pid });
  });

  it('uses a custom started payload', async () => {
    const h = makeHarness();
    await startWorker(
      makeSpec(h, { ticks: [], startedPayload: { intervalMs: 60_000, configured: true } }),
      h.runtime,
    );

    expect(JSON.parse(h.diagField(0, 'payload'))).toEqual({ intervalMs: 60_000, configured: true });
  });

  it('skips the started and stopped events when lifecycleDiag is off', async () => {
    const h = makeHarness();
    await startWorker(makeSpec(h, { ticks: [] }, { lifecycleDiag: false }), h.runtime);
    h.signals.emit('SIGTERM');
    await settle();

    expect(h.redis.xadd).not.toHaveBeenCalled();
    expect(h.exit).toHaveBeenCalledWith(0);
  });
});

describe('startWorker passes', () => {
  it('runs beforeFirstTick after the started event and before the first pass', async () => {
    const h = makeHarness();
    const order: string[] = [];
    h.redis.xadd.mockImplementation(async () => {
      order.push('diag');
      return '1-0';
    });
    await startWorker(
      makeSpec(h, {
        ticks: [
          tickJob({
            run: async () => {
              order.push('tick');
            },
          }),
        ],
        beforeFirstTick: async () => {
          order.push('before');
        },
      }),
      h.runtime,
    );

    expect(order).toEqual(['diag', 'before', 'tick']);
  });

  it('runs every pass once in order at startup, then on each interval', async () => {
    const h = makeHarness();
    const order: string[] = [];
    const fast = tickJob({
      intervalMs: 10 * SECOND,
      run: async () => {
        order.push('fast');
      },
    });
    const slow = tickJob({
      intervalMs: 25 * SECOND,
      run: async () => {
        order.push('slow');
      },
    });
    await startWorker(makeSpec(h, { ticks: [fast, slow] }), h.runtime);
    expect(order).toEqual(['fast', 'slow']);

    await vi.advanceTimersByTimeAsync(30 * SECOND);

    expect(order.filter((entry) => entry === 'fast')).toHaveLength(1 + 3);
    expect(order.filter((entry) => entry === 'slow')).toHaveLength(1 + 1);
  });

  it('skips the startup pass of a job that opts out and runs it one interval after startup', async () => {
    const h = makeHarness();
    const sweep = vi.fn().mockResolvedValue(undefined);
    await startWorker(
      makeSpec(h, { ticks: [tickJob({ run: sweep, runAtStartup: false })] }),
      h.runtime,
    );
    await settle();
    expect(sweep).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(10 * SECOND);

    expect(sweep).toHaveBeenCalledTimes(1);
  });

  it('aborts startup when a fatal first pass rejects and arms no interval', async () => {
    const h = makeHarness();
    const run = vi.fn().mockRejectedValue(new Error('first pass broke'));

    await expect(
      startWorker(makeSpec(h, { ticks: [tickJob({ run })] }), h.runtime),
    ).rejects.toThrow('first pass broke');
    await vi.advanceTimersByTimeAsync(60 * SECOND);

    expect(run).toHaveBeenCalledTimes(1);
  });

  it('logs and carries on when a first pass marked firstRunFailure log rejects', async () => {
    const h = makeHarness();
    const failing = vi.fn().mockRejectedValue(new Error('upstream outage'));
    const next = vi.fn().mockResolvedValue(undefined);

    await startWorker(
      makeSpec(h, {
        ticks: [
          tickJob({ run: failing, failureMessage: 'refresh failed', firstRunFailure: 'log' }),
          tickJob({ run: next }),
        ],
      }),
      h.runtime,
    );

    expect(h.log.error).toHaveBeenCalledWith({ err: 'upstream outage' }, 'refresh failed');
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('logs an interval pass failure with the pass failureMessage and keeps ticking', async () => {
    const h = makeHarness();
    const run = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('transient'))
      .mockResolvedValue(undefined);
    await startWorker(
      makeSpec(h, { ticks: [tickJob({ run, failureMessage: 'role-expirer tick failed' })] }),
      h.runtime,
    );

    await vi.advanceTimersByTimeAsync(20 * SECOND);

    expect(h.log.error).toHaveBeenCalledTimes(1);
    expect(h.log.error).toHaveBeenCalledWith({ err: 'transient' }, 'role-expirer tick failed');
    expect(run).toHaveBeenCalledTimes(3);
  });

  describe('overlap handling', () => {
    function slowTick(overlap: TickJob['overlap']) {
      let release: (() => void) | undefined;
      let concurrent = 0;
      let maxConcurrent = 0;
      let calls = 0;
      const job = tickJob({
        overlap,
        run: async () => {
          calls += 1;
          concurrent += 1;
          maxConcurrent = Math.max(maxConcurrent, concurrent);
          // Only the pass started by the interval hangs; the startup pass returns.
          if (calls > 1) {
            await new Promise<void>((resolve) => {
              release = resolve;
            });
          }
          concurrent -= 1;
        },
      });
      return {
        job,
        release: () => release?.(),
        stats: () => ({ calls, maxConcurrent }),
      };
    }

    it('skips an overlapping call silently by default', async () => {
      const h = makeHarness();
      const tick = slowTick(undefined);
      await startWorker(makeSpec(h, { ticks: [tick.job] }), h.runtime);

      await vi.advanceTimersByTimeAsync(10 * SECOND);
      await vi.advanceTimersByTimeAsync(10 * SECOND);

      expect(tick.stats()).toEqual({ calls: 2, maxConcurrent: 1 });
      expect(h.log.warn).not.toHaveBeenCalled();
      tick.release();
      await vi.advanceTimersByTimeAsync(10 * SECOND);
      expect(tick.stats().calls).toBe(3);
    });

    it('skips and warns when the pass carries a warn message', async () => {
      const h = makeHarness();
      const tick = slowTick({ warn: 'previous tick still running; skipping' });
      await startWorker(makeSpec(h, { ticks: [tick.job] }), h.runtime);

      await vi.advanceTimersByTimeAsync(10 * SECOND);
      await vi.advanceTimersByTimeAsync(10 * SECOND);

      expect(tick.stats()).toEqual({ calls: 2, maxConcurrent: 1 });
      expect(h.log.warn).toHaveBeenCalledWith('previous tick still running; skipping');
    });

    it('lets passes overlap when overlap is allow', async () => {
      const h = makeHarness();
      const tick = slowTick('allow');
      await startWorker(makeSpec(h, { ticks: [tick.job] }), h.runtime);

      await vi.advanceTimersByTimeAsync(10 * SECOND);
      await vi.advanceTimersByTimeAsync(10 * SECOND);

      expect(tick.stats()).toEqual({ calls: 3, maxConcurrent: 2 });
    });
  });
});

describe('startWorker shutdown', () => {
  it('stops intervals and the heartbeat, emits stopped, closes Postgres then Redis, exits 0', async () => {
    const events: string[] = [];
    const h = makeHarness(events);
    h.redis.xadd.mockImplementation(async (...args: unknown[]) => {
      events.push(`diag:${String(args[args.indexOf('kind') + 1])}`);
      return '1-0';
    });
    const run = vi.fn().mockResolvedValue(undefined);
    await startWorker(makeSpec(h, { ticks: [tickJob({ run })] }, { postgres: {} }), h.runtime);
    await settle();
    const heartbeatsBefore = h.redis.set.mock.calls.length;

    h.signals.emit('SIGTERM');
    await settle();
    await vi.advanceTimersByTimeAsync(60 * SECOND);

    expect(events).toEqual([
      'diag:role_expirer.started',
      'diag:role_expirer.stopped',
      'sql.end',
      'redis.quit',
    ]);
    expect(h.sql.end).toHaveBeenCalledWith({ timeout: 5 });
    expect(JSON.parse(h.diagField(1, 'payload'))).toEqual({ sig: 'SIGTERM' });
    expect(h.diagField(1, 'message')).toBe('role-expirer received SIGTERM');
    expect(h.log.info).toHaveBeenCalledWith({ sig: 'SIGTERM' }, 'shutdown');
    expect(run).toHaveBeenCalledTimes(1);
    expect(h.redis.set.mock.calls.length).toBe(heartbeatsBefore);
    expect(h.exit).toHaveBeenCalledTimes(1);
    expect(h.exit).toHaveBeenCalledWith(0);
  });

  it('runs the shutdown once for a repeated signal', async () => {
    const h = makeHarness();
    await startWorker(makeSpec(h, { ticks: [] }, { postgres: {} }), h.runtime);

    h.signals.emit('SIGTERM');
    h.signals.emit('SIGINT');
    h.signals.emit('SIGTERM');
    await settle();

    expect(h.sql.end).toHaveBeenCalledTimes(1);
    expect(h.redis.quit).toHaveBeenCalledTimes(1);
    expect(h.exit).toHaveBeenCalledTimes(1);
  });

  it('remembers a signal that arrives during the startup pass and never arms the intervals', async () => {
    const h = makeHarness();
    let finishFirstPass: (() => void) | undefined;
    const run = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishFirstPass = resolve;
        }),
    );
    const started = startWorker(
      makeSpec(h, { ticks: [tickJob({ run })] }, { postgres: {} }),
      h.runtime,
    );
    await settle();

    h.signals.emit('SIGTERM');
    await settle();
    expect(h.exit).not.toHaveBeenCalled();

    finishFirstPass?.();
    await started;
    await settle();
    await vi.advanceTimersByTimeAsync(60 * SECOND);

    expect(h.exit).toHaveBeenCalledWith(0);
    expect(h.diagKinds()).toEqual(['role_expirer.started', 'role_expirer.stopped']);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('logs shutdown failed and exits 1 when closing Postgres fails', async () => {
    const h = makeHarness();
    h.sql.end.mockRejectedValue(new Error('pool stuck'));
    await startWorker(makeSpec(h, { ticks: [] }, { postgres: {} }), h.runtime);

    h.signals.emit('SIGTERM');
    await settle();

    expect(h.log.error).toHaveBeenCalledWith({ err: 'pool stuck' }, 'shutdown failed');
    expect(h.exit).toHaveBeenCalledWith(1);
  });

  it('ignores a failing Redis quit', async () => {
    const h = makeHarness();
    h.redis.quit.mockRejectedValue(new Error('already closed'));
    await startWorker(makeSpec(h, { ticks: [] }), h.runtime);

    h.signals.emit('SIGTERM');
    await settle();

    expect(h.exit).toHaveBeenCalledWith(0);
  });
});

describe('tick timeout, stale heartbeat and shutdown drain', () => {
  /** A job whose startup pass returns and whose later passes hang until released. */
  function hangingTick(overrides: Partial<TickJob> = {}) {
    const releases: Array<() => void> = [];
    const signals: AbortSignal[] = [];
    let calls = 0;
    const job = tickJob({
      intervalMs: 10 * SECOND,
      timeoutMs: 5 * SECOND,
      run: async (signal?: AbortSignal) => {
        calls += 1;
        if (calls === 1) return;
        if (signal) signals.push(signal);
        await new Promise<void>((resolve) => releases.push(resolve));
      },
      ...overrides,
    });
    return { job, releases, signals, calls: () => calls };
  }

  it('times out a hanging pass: logs, emits a diag event, aborts the signal and keeps the process alive', async () => {
    const h = makeHarness();
    const tick = hangingTick();
    await startWorker(makeSpec(h, { ticks: [tick.job] }), h.runtime);
    await settle();

    await vi.advanceTimersByTimeAsync(10 * SECOND);
    expect(tick.calls()).toBe(2);
    await vi.advanceTimersByTimeAsync(5 * SECOND);

    expect(tick.signals[0]?.aborted).toBe(true);
    expect(h.log.error).toHaveBeenCalledWith(
      { err: expect.stringContaining('timed out after 5000 ms') },
      'tick failed',
    );
    expect(h.diagKinds()).toContain('role_expirer.tick_timeout');
    expect(h.exit).not.toHaveBeenCalled();
  });

  it('logs a failing tick_timeout diag emit instead of masking the timeout', async () => {
    const h = makeHarness();
    vi.mocked(createDiag).mockReturnValueOnce({
      emit: vi.fn(async (event) => {
        if (event.kind.endsWith('.tick_timeout')) throw new Error('diag stream down');
      }),
    });
    const tick = hangingTick();
    await startWorker(makeSpec(h, { ticks: [tick.job] }), h.runtime);
    await settle();

    await vi.advanceTimersByTimeAsync(15 * SECOND);

    expect(h.log.warn).toHaveBeenCalledWith(
      { err: 'diag stream down' },
      'tick_timeout diag failed',
    );
    expect(h.log.error).toHaveBeenCalledWith(
      { err: expect.stringContaining('timed out after 5000 ms') },
      'tick failed',
    );
    expect(h.exit).not.toHaveBeenCalled();
  });

  it('does not start a second pass while a timed-out pass that ignores the signal still runs', async () => {
    const h = makeHarness();
    const tick = hangingTick();
    await startWorker(makeSpec(h, { ticks: [tick.job] }), h.runtime);
    await settle();

    await vi.advanceTimersByTimeAsync(60 * SECOND);
    expect(tick.calls()).toBe(2);

    tick.releases[0]?.();
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    expect(tick.calls()).toBe(3);
  });

  it('logs a warning when a timed-out pass later fails instead of dropping the error', async () => {
    const h = makeHarness();
    const rejections: Array<(err: Error) => void> = [];
    let calls = 0;
    const job = tickJob({
      intervalMs: 10 * SECOND,
      timeoutMs: 5 * SECOND,
      run: async () => {
        calls += 1;
        if (calls === 1) return;
        await new Promise<void>((_, reject) => rejections.push(reject));
      },
    });
    await startWorker(makeSpec(h, { ticks: [job] }), h.runtime);
    await settle();

    await vi.advanceTimersByTimeAsync(15 * SECOND);
    rejections[0]?.(new Error('late boom'));
    await vi.advanceTimersByTimeAsync(0);

    expect(h.log.warn).toHaveBeenCalledWith(
      { err: 'late boom' },
      expect.stringContaining('(after timeout)'),
    );
    expect(h.exit).not.toHaveBeenCalled();
  });

  it('stops publishing the heartbeat once no pass completed within the stale window, and resumes after one does', async () => {
    const h = makeHarness();
    const tick = hangingTick();
    await startWorker(makeSpec(h, { ticks: [tick.job] }), h.runtime);
    await settle();

    // stale window = 3 intervals + the pass timeout = 35 s
    await vi.advanceTimersByTimeAsync(30 * SECOND);
    const beatsWhileFresh = h.redis.set.mock.calls.length;
    await vi.advanceTimersByTimeAsync(4 * SECOND);
    expect(beatsWhileFresh).toBeGreaterThan(1);

    await vi.advanceTimersByTimeAsync(6 * SECOND);
    const beatsAtStale = h.redis.set.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20 * SECOND);
    expect(h.redis.set.mock.calls.length).toBe(beatsAtStale);

    tick.releases[0]?.();
    await vi.advanceTimersByTimeAsync(20 * SECOND);
    expect(h.redis.set.mock.calls.length).toBeGreaterThan(beatsAtStale);
  });

  it('honours an explicit staleAfterMs', async () => {
    const h = makeHarness();
    const tick = hangingTick({ staleAfterMs: 12 * SECOND, timeoutMs: 600 * SECOND });
    await startWorker(makeSpec(h, { ticks: [tick.job] }), h.runtime);
    await settle();

    await vi.advanceTimersByTimeAsync(20 * SECOND);
    const beats = h.redis.set.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20 * SECOND);
    expect(h.redis.set.mock.calls.length).toBe(beats);
  });

  it('waits for an in-flight pass during shutdown before closing Postgres and Redis', async () => {
    const events: string[] = [];
    const h = makeHarness(events);
    const tick = hangingTick({ timeoutMs: 600 * SECOND });
    await startWorker(makeSpec(h, { ticks: [tick.job] }, { postgres: {} }), h.runtime);
    await settle();
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    expect(tick.calls()).toBe(2);

    h.signals.emit('SIGTERM');
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    expect(h.sql.end).not.toHaveBeenCalled();
    expect(h.exit).not.toHaveBeenCalled();

    tick.releases[0]?.();
    await settle();
    expect(events).toEqual(['sql.end', 'redis.quit']);
    expect(h.exit).toHaveBeenCalledWith(0);
  });

  it('stops waiting for a stuck pass after shutdownTickWaitMs, aborts it and still closes the resources', async () => {
    const h = makeHarness();
    const tick = hangingTick({ timeoutMs: 600 * SECOND });
    await startWorker(
      makeSpec(h, { ticks: [tick.job] }, { postgres: {}, shutdownTickWaitMs: 8 * SECOND }),
      h.runtime,
    );
    await settle();
    await vi.advanceTimersByTimeAsync(10 * SECOND);

    h.signals.emit('SIGTERM');
    await vi.advanceTimersByTimeAsync(7 * SECOND);
    expect(h.sql.end).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2 * SECOND);

    expect(tick.signals[0]?.aborted).toBe(true);
    expect(h.log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ waitedMs: 8 * SECOND }),
      expect.stringContaining('in-flight'),
    );
    expect(h.sql.end).toHaveBeenCalledTimes(1);
    expect(h.exit).toHaveBeenCalledWith(0);
  });
});

describe('startWorker redis timeout and logger', () => {
  it('hands a custom Redis command timeout to the client factory', async () => {
    const h = makeHarness();
    await startWorker(
      makeSpec(h, { ticks: [] }, { redis: { commandTimeoutMs: 15_000 } }),
      h.runtime,
    );

    expect(h.createRedis).toHaveBeenCalledWith('redis://cache/0', h.log, 15_000);
  });

  it('creates the worker logger itself when the spec has none', async () => {
    const h = makeHarness();
    const setup = vi.fn(() => ({ ticks: [] }) satisfies WorkerPlan);
    await startWorker({ name: 'ban-sync', entrypoint: 'file:///unused.js', setup }, h.runtime);

    const ctx = (setup.mock.calls[0] as unknown[])[0] as { log: Logger };
    expect(ctx.log.bindings()).toEqual({ service: 'worker-ban-sync' });
    expect(h.createRedis).toHaveBeenCalledWith('redis://cache/0', expect.anything(), 5_000);
  });

  it('copies the created logger into the panel log stream when a log source is set', async () => {
    vi.useRealTimers();
    const h = makeHarness();
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    await startWorker(
      {
        name: 'rcon',
        entrypoint: 'file:///unused.js',
        redis: { logSource: 'rcon' },
        setup: (ctx) => {
          ctx.log.info('worker ready');
          return { ticks: [] };
        },
      },
      h.runtime,
    );
    await vi.waitFor(() =>
      expect(h.redis.xadd.mock.calls.some((call) => call[0] === 'panel:logs')).toBe(true),
    );
    stdout.mockRestore();
  });

  it('exits 1 on a missing URL before any logger of the spec exists', async () => {
    const h = makeHarness();
    h.runtime.env = { REDIS_URL: 'redis://cache/0' };
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);

    await expect(
      startWorker(
        {
          name: 'ban-sync',
          entrypoint: 'file:///unused.js',
          postgres: {},
          setup: () => ({ ticks: [] }),
        },
        h.runtime,
      ),
    ).rejects.toThrow('DATABASE_URL is required');

    expect(h.exit).toHaveBeenCalledWith(1);
    stdout.mockRestore();
  });
});

describe('startWorker loops, health gate, cleanup and watchdog', () => {
  /** A loop that runs until the test releases or fails it; records the control it was given. */
  function controlledLoop(overrides: Partial<LoopJob> = {}) {
    const controls: LoopControl[] = [];
    let release: () => void = () => undefined;
    let fail: (err: Error) => void = () => undefined;
    const job: LoopJob = {
      name: 'consumer',
      staleAfterMs: 10 * SECOND,
      run: (control) => {
        controls.push(control);
        return new Promise<void>((resolve, reject) => {
          release = resolve;
          fail = reject;
        });
      },
      ...overrides,
    };
    return { job, controls, release: () => release(), fail: (err: Error) => fail(err) };
  }

  it('starts the loop after the startup passes and tells it to stop at shutdown', async () => {
    const events: string[] = [];
    const h = makeHarness(events);
    const loop = controlledLoop({ stop: () => void events.push('loop.stop') });
    const cleanup = vi.fn(async () => void events.push('cleanup'));
    h.redis.xadd.mockImplementation(async (...args: unknown[]) => {
      events.push(`diag:${String(args[args.indexOf('kind') + 1])}`);
      return '1-0';
    });
    let finishFirstPass: () => void = () => undefined;
    const run = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishFirstPass = resolve;
        }),
    );
    const started = startWorker(
      makeSpec(h, { ticks: [tickJob({ run })], loops: [loop.job], cleanup }, { postgres: {} }),
      h.runtime,
    );
    await settle();
    expect(loop.controls).toHaveLength(0);

    finishFirstPass();
    await started;
    expect(loop.controls).toHaveLength(1);
    expect(loop.controls[0]?.shouldStop()).toBe(false);

    h.signals.emit('SIGTERM');
    await settle();
    expect(loop.controls[0]?.shouldStop()).toBe(true);
    // The loop is still running, so shutdown waits for it.
    expect(h.exit).not.toHaveBeenCalled();
    loop.release();
    await settle();

    expect(events).toEqual([
      'diag:role_expirer.started',
      'loop.stop',
      'cleanup',
      'diag:role_expirer.stopped',
      'sql.end',
      'redis.quit',
    ]);
    expect(h.exit).toHaveBeenCalledWith(0);
  });

  it('never starts a loop when a signal arrives during the startup pass', async () => {
    const h = makeHarness();
    const loop = controlledLoop();
    let finishFirstPass: () => void = () => undefined;
    const run = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishFirstPass = resolve;
        }),
    );
    const started = startWorker(
      makeSpec(h, { ticks: [tickJob({ run })], loops: [loop.job] }),
      h.runtime,
    );
    await settle();
    h.signals.emit('SIGTERM');
    finishFirstPass();
    await started;
    await settle();

    expect(loop.controls).toHaveLength(0);
    expect(h.exit).toHaveBeenCalledWith(0);
  });

  it('exits 1 when a loop returns before shutdown', async () => {
    const h = makeHarness();
    const loop = controlledLoop();
    await startWorker(makeSpec(h, { ticks: [], loops: [loop.job] }), h.runtime);

    loop.release();
    await settle();

    expect(h.log.fatal).toHaveBeenCalledWith(
      { loop: 'consumer' },
      'loop exited unexpectedly; exiting so the worker restarts',
    );
    expect(h.exit).toHaveBeenCalledWith(1);
  });

  it('exits 1 when a loop throws before shutdown', async () => {
    const h = makeHarness();
    const loop = controlledLoop();
    await startWorker(makeSpec(h, { ticks: [], loops: [loop.job] }), h.runtime);

    loop.fail(new Error('stream gone'));
    await settle();

    expect(h.log.fatal).toHaveBeenCalledWith(
      { loop: 'consumer', err: 'stream gone' },
      'loop crashed; exiting so the worker restarts',
    );
    expect(h.exit).toHaveBeenCalledWith(1);
  });

  it('logs a loop that fails while the worker shuts down and still exits 0', async () => {
    const h = makeHarness();
    const loop = controlledLoop();
    await startWorker(makeSpec(h, { ticks: [], loops: [loop.job] }), h.runtime);

    h.signals.emit('SIGTERM');
    await settle();
    loop.fail(new Error('connection closed'));
    await settle();

    expect(h.log.error).toHaveBeenCalledWith(
      { loop: 'consumer', err: 'connection closed' },
      'loop failed during shutdown',
    );
    expect(h.log.fatal).not.toHaveBeenCalled();
    expect(h.exit).toHaveBeenCalledTimes(1);
    expect(h.exit).toHaveBeenCalledWith(0);
  });

  it('stops waiting for a loop that ignores the stop request after shutdownTickWaitMs and still closes the resources', async () => {
    const events: string[] = [];
    const h = makeHarness(events);
    const loop = controlledLoop();
    const cleanup = vi.fn(async () => void events.push('cleanup'));
    await startWorker(
      makeSpec(
        h,
        { ticks: [], loops: [loop.job], cleanup },
        { postgres: {}, shutdownTickWaitMs: 8 * SECOND },
      ),
      h.runtime,
    );
    await settle();

    h.signals.emit('SIGTERM');
    await vi.advanceTimersByTimeAsync(7 * SECOND);
    expect(cleanup).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2 * SECOND);

    expect(h.log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ waitedMs: 8 * SECOND, loops: ['consumer'] }),
      expect.stringContaining('loops'),
    );
    expect(events).toEqual(expect.arrayContaining(['cleanup', 'sql.end', 'redis.quit']));
    expect(h.exit).toHaveBeenCalledWith(0);
  });

  it('stops publishing the heartbeat while a loop makes no progress, and resumes when it does', async () => {
    const h = makeHarness();
    const loop = controlledLoop({ staleAfterMs: 12 * SECOND });
    await startWorker(makeSpec(h, { ticks: [], loops: [loop.job] }), h.runtime);
    await settle();

    await vi.advanceTimersByTimeAsync(10 * SECOND);
    const beatsWhileFresh = h.redis.set.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    const beatsAtStale = h.redis.set.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20 * SECOND);
    expect(h.redis.set.mock.calls.length).toBe(beatsAtStale);
    expect(beatsAtStale).toBeGreaterThanOrEqual(beatsWhileFresh);

    loop.controls[0]?.markProgress();
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    expect(h.redis.set.mock.calls.length).toBeGreaterThan(beatsAtStale);
  });

  it('keeps beating for a loop without a stale window, however long it stays silent', async () => {
    const h = makeHarness();
    const loop = controlledLoop();
    const { staleAfterMs: _omitted, ...ungated } = loop.job;
    await startWorker(makeSpec(h, { ticks: [], loops: [ungated] }), h.runtime);
    await settle();

    loop.controls[0]?.markProgress();
    await vi.advanceTimersByTimeAsync(60 * SECOND);
    const beats = h.redis.set.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60 * SECOND);

    expect(h.redis.set.mock.calls.length).toBeGreaterThan(beats);
  });

  it('stops publishing the heartbeat while the plan reports itself unhealthy', async () => {
    const h = makeHarness();
    let healthy = true;
    await startWorker(makeSpec(h, { ticks: [], healthy: () => healthy }), h.runtime);
    await settle();
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    const beatsWhileHealthy = h.redis.set.mock.calls.length;

    healthy = false;
    await vi.advanceTimersByTimeAsync(20 * SECOND);
    const beatsAtUnhealthy = h.redis.set.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20 * SECOND);
    expect(h.redis.set.mock.calls.length).toBe(beatsAtUnhealthy);

    healthy = true;
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    expect(h.redis.set.mock.calls.length).toBeGreaterThan(beatsAtUnhealthy);
    expect(beatsWhileHealthy).toBeGreaterThan(0);
  });

  it('forces exit 0 when the shutdown outlasts the watchdog, and disarms it otherwise', async () => {
    const stuck = makeHarness();
    await startWorker(
      makeSpec(
        stuck,
        { ticks: [], cleanup: () => new Promise<void>(() => undefined) },
        { shutdownWatchdogMs: 3 * SECOND },
      ),
      stuck.runtime,
    );
    stuck.signals.emit('SIGTERM');
    await vi.advanceTimersByTimeAsync(2 * SECOND);
    expect(stuck.exit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2 * SECOND);
    expect(stuck.log.warn).toHaveBeenCalledWith('graceful shutdown timed out; forcing exit');
    expect(stuck.exit).toHaveBeenCalledWith(0);

    const clean = makeHarness();
    await startWorker(
      makeSpec(clean, { ticks: [] }, { shutdownWatchdogMs: 3 * SECOND }),
      clean.runtime,
    );
    clean.signals.emit('SIGTERM');
    await settle();
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    expect(clean.exit).toHaveBeenCalledTimes(1);
  });
});

describe('runWorker', () => {
  it('does not start a worker whose module is only imported', async () => {
    const h = makeHarness();
    const setup = vi.fn(() => ({ ticks: [] }) satisfies WorkerPlan);

    runWorker({
      name: 'role-expirer',
      log: h.log as unknown as Logger,
      entrypoint: pathToFileURL('/definitely/not/the/entry/script.js').href,
      setup,
    });
    await settle();

    expect(setup).not.toHaveBeenCalled();
    expect(h.log.fatal).not.toHaveBeenCalled();
  });

  it('logs fatal and exits 1 when startup fails in the entry script', async () => {
    const h = makeHarness();
    vi.stubEnv('DATABASE_URL', '');
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const setup = vi.fn(() => ({ ticks: [] }) satisfies WorkerPlan);

    runWorker({
      name: 'role-expirer',
      log: h.log as unknown as Logger,
      entrypoint: pathToFileURL(String(process.argv[1])).href,
      postgres: {},
      setup,
    });
    await settle();

    expect(h.log.fatal).toHaveBeenCalledWith('DATABASE_URL is required');
    expect(h.log.fatal).toHaveBeenCalledWith({ err: 'DATABASE_URL is required' }, 'fatal');
    expect(exit).toHaveBeenCalledWith(1);
    expect(setup).not.toHaveBeenCalled();
  });
});

describe('runWorker without a spec logger', () => {
  it('reports a startup failure through the worker logger and exits 1', async () => {
    vi.stubEnv('DATABASE_URL', '');
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);

    runWorker({
      name: 'role-expirer',
      entrypoint: pathToFileURL(String(process.argv[1])).href,
      postgres: {},
      setup: () => ({ ticks: [] }),
    });
    await settle();

    expect(exit).toHaveBeenCalledWith(1);
    expect(stdout.mock.calls.some((call) => String(call[0]).includes('"fatal"'))).toBe(true);
  });
});

describe('typed context', () => {
  it('types sql, db and redis from the declared resources', () => {
    const h = makeHarness();
    const required: WorkerSpec<{ drizzle: true }, undefined> = {
      name: 'a',
      log: h.log as unknown as Logger,
      entrypoint: 'file:///unused.js',
      postgres: { drizzle: true },
      setup: (ctx) => {
        const sql: postgres.Sql = ctx.sql;
        const db: DatabaseClient = ctx.db;
        const redis: Redis = ctx.redis;
        void [sql, db, redis];
        return { ticks: [] };
      },
    };
    const optional: WorkerSpec<{ optional: true }, { optional: true }> = {
      name: 'b',
      log: h.log as unknown as Logger,
      entrypoint: 'file:///unused.js',
      postgres: { optional: true },
      redis: { optional: true },
      setup: (ctx) => {
        const sql: postgres.Sql | null = ctx.sql;
        const redis: Redis | null = ctx.redis;
        void [sql, redis];
        return { ticks: [] };
      },
    };
    expect([required.name, optional.name]).toEqual(['a', 'b']);
  });
});
