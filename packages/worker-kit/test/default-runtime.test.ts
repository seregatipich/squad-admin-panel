import { EventEmitter } from 'node:events';
import type { Logger } from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const redisInstances: Array<{
  url: string;
  options: {
    maxRetriesPerRequest: null;
    commandTimeout: number;
    enableReadyCheck: boolean;
    retryStrategy: (times: number) => number;
  };
  handlers: Record<string, (...args: never[]) => void>;
}> = [];
const postgresCalls: Array<{ url: string; options: unknown }> = [];
const drizzleCalls: Array<{ client: unknown; config: unknown }> = [];

vi.mock('ioredis', () => ({
  default: class FakeRedis {
    handlers: Record<string, (...args: never[]) => void> = {};
    constructor(
      readonly url: string,
      readonly options: (typeof redisInstances)[number]['options'],
    ) {
      redisInstances.push(this as unknown as (typeof redisInstances)[number]);
    }
    on(event: string, handler: (...args: never[]) => void) {
      this.handlers[event] = handler;
      return this;
    }
    set = vi.fn().mockResolvedValue('OK');
    xadd = vi.fn().mockResolvedValue('1-0');
    quit = vi.fn().mockResolvedValue('OK');
  },
}));
vi.mock('postgres', () => ({
  default: (url: string, options: unknown) => {
    postgresCalls.push({ url, options });
    return { end: vi.fn().mockResolvedValue(undefined) };
  },
}));
vi.mock('drizzle-orm/postgres-js', () => ({
  drizzle: (client: unknown, config: unknown) => {
    drizzleCalls.push({ client, config });
    return { drizzled: true };
  },
}));

const serviceClients: Array<{ url: string; options: unknown }> = [];
vi.mock('@squad/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@squad/db')>();
  return {
    ...actual,
    createDatabaseClient: (url: string, options: unknown) => {
      serviceClients.push({ url, options });
      return { $client: { end: vi.fn().mockResolvedValue(undefined) }, service: true };
    },
  };
});

import { startWorker } from '../src/index.js';

describe('startWorker default runtime', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    redisInstances.length = 0;
    postgresCalls.length = 0;
    drizzleCalls.length = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('opens Redis, Postgres and Drizzle from the process environment', async () => {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), debug: vi.fn() };
    const setup = vi.fn(() => ({ ticks: [] }));
    const signals = new EventEmitter();

    await startWorker(
      {
        name: 'role-expirer',
        log: log as unknown as Logger,
        entrypoint: 'file:///unused.js',
        postgres: { drizzle: true },
        setup,
      },
      {
        env: { DATABASE_URL: 'postgres://db/test', REDIS_URL: 'redis://cache/0' },
        exit: vi.fn(),
        signalTarget: signals as never,
      },
    );

    expect(postgresCalls).toEqual([
      {
        url: 'postgres://db/test',
        options: {
          max: 4,
          prepare: false,
          connection: {
            statement_timeout: '600000',
            lock_timeout: '60000',
            idle_in_transaction_session_timeout: '600000',
            client_connection_check_interval: '10000',
          },
        },
      },
    ]);
    expect(drizzleCalls).toHaveLength(1);
    expect(drizzleCalls[0]?.config).toHaveProperty('schema');
    const ctx = (setup.mock.calls[0] as unknown[])[0] as { db: unknown };
    expect(ctx.db).toEqual({ drizzled: true });

    const redis = redisInstances[0];
    expect(redis?.url).toBe('redis://cache/0');
    expect(redis?.options.maxRetriesPerRequest).toBeNull();
    expect(redis?.options.enableReadyCheck).toBe(true);
    expect(redis?.options.commandTimeout).toBe(5_000);
  });

  it('opens a service database through createDatabaseClient when asked to', async () => {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), debug: vi.fn() };
    const setup = vi.fn(() => ({ ticks: [] }));
    serviceClients.length = 0;

    await startWorker(
      {
        name: 'automation',
        log: log as unknown as Logger,
        entrypoint: 'file:///unused.js',
        postgres: { service: true },
        setup,
      },
      {
        env: { DATABASE_URL: 'postgres://db/test', REDIS_URL: 'redis://cache/0' },
        exit: vi.fn(),
        signalTarget: new EventEmitter() as never,
      },
    );

    expect(postgresCalls).toEqual([]);
    expect(serviceClients).toEqual([
      {
        url: 'postgres://db/test',
        options: {
          timeouts: {
            statementTimeoutMs: 600_000,
            lockTimeoutMs: 60_000,
            idleInTransactionSessionTimeoutMs: 600_000,
          },
        },
      },
    ]);
    const ctx = (setup.mock.calls[0] as unknown[])[0] as { db: { service: boolean }; sql: unknown };
    expect(ctx.db.service).toBe(true);
    expect(ctx.sql).toBeDefined();
  });

  it('backs Redis reconnects off exponentially to a 2 s ceiling, randomised so workers do not reconnect in lockstep', async () => {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), debug: vi.fn() };
    await startWorker(
      {
        name: 'role-expirer',
        log: log as unknown as Logger,
        entrypoint: 'file:///unused.js',
        setup: () => ({ ticks: [] }),
      },
      {
        env: { REDIS_URL: 'redis://cache/0' },
        exit: vi.fn(),
        signalTarget: new EventEmitter() as never,
      },
    );

    const strategy = redisInstances[0]?.options.retryStrategy;
    for (const [attempt, step] of [
      [1, 400],
      [2, 800],
      [3, 1600],
      [4, 2000],
      [50, 2000],
    ] as const) {
      const delay = strategy?.(attempt) ?? 0;
      expect(delay).toBeGreaterThanOrEqual(step / 2);
      expect(delay).toBeLessThanOrEqual(step);
    }
  });

  it('logs Redis errors and reconnects without throwing', async () => {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), debug: vi.fn() };
    await startWorker(
      {
        name: 'role-expirer',
        log: log as unknown as Logger,
        entrypoint: 'file:///unused.js',
        setup: () => ({ ticks: [] }),
      },
      {
        env: { REDIS_URL: 'redis://cache/0' },
        exit: vi.fn(),
        signalTarget: new EventEmitter() as never,
      },
    );

    const handlers = redisInstances[0]?.handlers ?? {};
    (handlers.error as (err: Error) => void)(new Error('ECONNREFUSED'));
    (handlers.reconnecting as (delay: number) => void)(400);

    expect(log.warn).toHaveBeenCalledWith({ err: 'ECONNREFUSED' }, 'redis error (will retry)');
    expect(log.info).toHaveBeenCalledWith({ delay: 400 }, 'redis reconnecting');
  });
});
