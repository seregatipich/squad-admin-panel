import type Redis from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import { sendRconCommandViaWorker } from '../src/lib/rcon-worker-command.js';

function makeRedis(status: unknown, result: unknown = null) {
  const store = new Map<string, string>();
  if (status !== undefined) {
    store.set('rcon:status:srv-1', typeof status === 'string' ? status : JSON.stringify(status));
  }
  if (result !== null) {
    store.set('rcon:command-result:req-1', JSON.stringify(result));
  }
  return {
    get: vi.fn((key: string) => Promise.resolve(store.get(key) ?? null)),
    xadd: vi.fn().mockResolvedValue('1700-0'),
    del: vi.fn((key: string) => {
      store.delete(key);
      return Promise.resolve(1);
    }),
  } as unknown as Redis & {
    get: ReturnType<typeof vi.fn>;
    xadd: ReturnType<typeof vi.fn>;
    del: ReturnType<typeof vi.fn>;
  };
}

describe('sendRconCommandViaWorker', () => {
  it('does not enqueue when worker-rcon is not connected', async () => {
    const redis = makeRedis({ state: 'connecting' });

    const result = await sendRconCommandViaWorker(redis, {
      serverId: 'srv-1',
      command: 'AdminEndMatch',
      requestId: 'req-1',
      timeoutMs: 1,
      pollIntervalMs: 0,
    });

    expect(result).toEqual({ attempted: false, reason: 'worker_not_connected' });
    expect(redis.xadd).not.toHaveBeenCalled();
  });

  it('enqueues a whitelisted command and returns the worker result', async () => {
    const redis = makeRedis(
      { state: 'connected' },
      {
        ok: true,
        server_id: 'srv-1',
        request_id: 'req-1',
        command: 'AdminReloadServerConfig',
        response: 'Reloaded',
        completed_at: '2026-07-07T12:00:01.000Z',
        duration_ms: 12,
      },
    );

    const result = await sendRconCommandViaWorker(redis, {
      serverId: 'srv-1',
      command: 'AdminReloadServerConfig',
      requestId: 'req-1',
      timeoutMs: 5_000, // the result is already stored, so this returns on the first poll; a tiny budget flakes under load
      pollIntervalMs: 0,
    });

    expect(redis.xadd).toHaveBeenCalledWith(
      'rcon:commands:srv-1',
      'MAXLEN',
      '~',
      '500',
      '*',
      'request',
      expect.stringContaining('"command":"AdminReloadServerConfig"'),
      'deadline_at',
      expect.any(String),
      'source',
      'api',
    );
    expect(result).toMatchObject({
      attempted: true,
      ok: true,
      requestId: 'req-1',
      response: 'Reloaded',
      via: 'worker-rcon',
    });
    expect(redis.del).toHaveBeenCalledWith('rcon:command-result:req-1');
  });

  it('times out after enqueue without suggesting a direct retry', async () => {
    const redis = makeRedis({ state: 'connected' });

    const result = await sendRconCommandViaWorker(redis, {
      serverId: 'srv-1',
      command: 'AdminEndMatch',
      requestId: 'req-1',
      timeoutMs: 1,
      pollIntervalMs: 0,
    });

    expect(redis.xadd).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      attempted: true,
      ok: false,
      requestId: 'req-1',
      reason: 'timeout',
      stage: 'indeterminate',
      via: 'worker-rcon',
    });
  });

  it('backs the result poll off instead of reading Redis every 100 ms for the whole wait', async () => {
    vi.useFakeTimers();
    try {
      const redis = makeRedis({ state: 'connected' });

      const pending = sendRconCommandViaWorker(redis, {
        serverId: 'srv-1',
        command: 'AdminEndMatch',
        requestId: 'req-1',
        timeoutMs: 4_000,
      });
      await vi.advanceTimersByTimeAsync(4_500);
      const result = await pending;

      expect(result).toMatchObject({ attempted: true, ok: false, reason: 'timeout' });
      // One status read plus the polls: a fixed 100 ms cadence made ~40.
      expect(redis.get.mock.calls.length).toBeLessThanOrEqual(22);
      expect(redis.get.mock.calls.length).toBeGreaterThan(10);
    } finally {
      vi.useRealTimers();
    }
  });

  it('returns worker_rejected when the worker result payload is malformed', async () => {
    const redis = makeRedis({ state: 'connected' }, null);
    redis.get.mockImplementation((key: string) => {
      if (key === 'rcon:status:srv-1')
        return Promise.resolve(JSON.stringify({ state: 'connected' }));
      if (key === 'rcon:command-result:req-1') return Promise.resolve('{bad json');
      return Promise.resolve(null);
    });

    const result = await sendRconCommandViaWorker(redis, {
      serverId: 'srv-1',
      command: 'AdminEndMatch',
      requestId: 'req-1',
      timeoutMs: 5_000, // the result is already stored, so this returns on the first poll; a tiny budget flakes under load
      pollIntervalMs: 0,
    });

    expect(result).toMatchObject({
      attempted: true,
      ok: false,
      requestId: 'req-1',
      reason: 'worker_rejected',
      via: 'worker-rcon',
    });
  });

  it('maps a Redis failure on the status check to worker_unavailable instead of throwing (#66)', async () => {
    const redis = makeRedis({ state: 'connected' });
    redis.get.mockRejectedValueOnce(new Error('ECONNREFUSED'));

    const result = await sendRconCommandViaWorker(redis, {
      serverId: 'srv-1',
      command: 'AdminEndMatch',
      requestId: 'req-1',
      timeoutMs: 1,
      pollIntervalMs: 0,
    });

    expect(result).toEqual({
      attempted: false,
      reason: 'worker_unavailable',
      detail: 'ECONNREFUSED',
    });
    expect(redis.xadd).not.toHaveBeenCalled();
  });

  it('reports an unobservable result as a timeout when polling Redis fails after enqueue (#66)', async () => {
    const redis = makeRedis({ state: 'connected' });
    redis.get.mockImplementation((key: string) =>
      key.startsWith('rcon:status:')
        ? Promise.resolve(JSON.stringify({ state: 'connected' }))
        : Promise.reject(new Error('ECONNRESET')),
    );

    const result = await sendRconCommandViaWorker(redis, {
      serverId: 'srv-1',
      command: 'AdminEndMatch',
      requestId: 'req-1',
      timeoutMs: 50,
      pollIntervalMs: 1,
    });

    expect(result).toEqual({
      attempted: true,
      ok: false,
      requestId: 'req-1',
      reason: 'timeout',
      stage: 'indeterminate',
      detail: 'ECONNRESET',
      via: 'worker-rcon',
    });
  });

  it('stamps the stream entry with a deadline at the end of its own wait (#36 findings 1337/39)', async () => {
    const redis = makeRedis({ state: 'connected' });
    const before = Date.now();

    const result = await sendRconCommandViaWorker(redis, {
      serverId: 'srv-1',
      command: 'AdminEndMatch',
      requestId: 'req-1',
      timeoutMs: 50,
      pollIntervalMs: 5,
    });

    expect(result).toMatchObject({ attempted: true, ok: false, reason: 'timeout' });
    const args = redis.xadd.mock.calls[0] as string[];
    expect(args[7]).toBe('deadline_at');
    const deadline = Date.parse(args[8] ?? '');
    expect(deadline).toBeGreaterThanOrEqual(before + 50);
    expect(deadline).toBeLessThanOrEqual(Date.now() + 50);
  });
});
