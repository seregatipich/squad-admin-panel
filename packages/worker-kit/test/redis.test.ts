import { describe, expect, it, vi } from 'vitest';

const created: Array<{
  url: string;
  options: Record<string, unknown> & { retryStrategy: (times: number) => number };
  handlers: Record<string, (...args: never[]) => void>;
}> = [];

vi.mock('ioredis', () => ({
  default: class FakeRedis {
    handlers: Record<string, (...args: never[]) => void> = {};
    constructor(
      readonly url: string,
      readonly options: (typeof created)[number]['options'],
    ) {
      created.push(this as unknown as (typeof created)[number]);
    }
    on(event: string, handler: (...args: never[]) => void) {
      this.handlers[event] = handler;
      return this;
    }
  },
}));

import { createWorkerRedis, redisReconnectDelayMs } from '../src/redis.js';

describe('redisReconnectDelayMs', () => {
  it.each([
    [1, 400],
    [2, 800],
    [3, 1_600],
    [4, 2_000],
    [50, 2_000],
  ])('attempt %i is randomised between half the step and the step %i ms', (attempt, step) => {
    expect(redisReconnectDelayMs(attempt, () => 0)).toBe(step / 2);
    expect(redisReconnectDelayMs(attempt, () => 0.999999)).toBe(step);
    const delay = redisReconnectDelayMs(attempt);
    expect(delay).toBeGreaterThanOrEqual(step / 2);
    expect(delay).toBeLessThanOrEqual(step);
  });

  it('does not return the same delay for every client', () => {
    const delays = new Set(Array.from({ length: 50 }, () => redisReconnectDelayMs(4)));
    expect(delays.size).toBeGreaterThan(1);
  });
});

describe('createWorkerRedis', () => {
  it('opens the connection with the shared options and the given commandTimeout', () => {
    createWorkerRedis('redis://cache/0', { commandTimeout: 15_000 });

    const client = created.at(-1);
    expect(client?.url).toBe('redis://cache/0');
    expect(client?.options).toMatchObject({
      maxRetriesPerRequest: null,
      commandTimeout: 15_000,
      enableReadyCheck: true,
    });
    expect(client?.options.retryStrategy(1)).toBeGreaterThanOrEqual(200);
    expect(client?.options.retryStrategy(1)).toBeLessThanOrEqual(400);
    expect(client?.handlers).toEqual({});
  });

  it('logs connection errors and reconnects when given a logger', () => {
    const log = { warn: vi.fn(), info: vi.fn() };
    createWorkerRedis('redis://cache/0', { commandTimeout: 5_000, log });

    const client = created.at(-1);
    (client?.handlers.error as (err: Error) => void)(new Error('ECONNRESET'));
    (client?.handlers.reconnecting as (delay: number) => void)(800);

    expect(log.warn).toHaveBeenCalledWith({ err: 'ECONNRESET' }, 'redis error (will retry)');
    expect(log.info).toHaveBeenCalledWith({ delay: 800 }, 'redis reconnecting');
  });
});
