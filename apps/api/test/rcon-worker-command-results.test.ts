import type Redis from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import { sendRconCommandViaWorker } from '../src/lib/rcon-worker-command.js';

/**
 * Result and status handling of `sendRconCommandViaWorker` that
 * `rcon-worker-command.test.ts` does not reach: a worker that reports a
 * failure, a result that is JSON but not a valid result, and a status
 * snapshot that is not JSON.
 */

const STATUS_KEY = 'rcon:status:srv-1';
const RESULT_KEY = 'rcon:command-result:req-1';

function redisWith(values: Record<string, string>) {
  return {
    get: vi.fn((key: string) => Promise.resolve(values[key] ?? null)),
    xadd: vi.fn().mockResolvedValue('1700-0'),
    del: vi.fn().mockResolvedValue(1),
  } as unknown as Redis & { xadd: ReturnType<typeof vi.fn>; del: ReturnType<typeof vi.fn> };
}

const connected = JSON.stringify({ state: 'connected' });

async function send(redis: Redis) {
  return sendRconCommandViaWorker(redis, {
    serverId: 'srv-1',
    command: 'AdminEndMatch',
    requestId: 'req-1',
    timeoutMs: 5_000,
    pollIntervalMs: 0,
  });
}

describe('sendRconCommandViaWorker results', () => {
  it('returns worker_rejected with the worker error when the worker reports a failed command', async () => {
    const redis = redisWith({
      [STATUS_KEY]: connected,
      [RESULT_KEY]: JSON.stringify({
        ok: false,
        server_id: 'srv-1',
        request_id: 'req-1',
        error: 'rcon auth lost',
        completed_at: '2026-07-07T12:00:01.000Z',
        duration_ms: 3,
      }),
    });

    const result = await send(redis);

    expect(result).toEqual({
      attempted: true,
      ok: false,
      requestId: 'req-1',
      reason: 'worker_rejected',
      detail: 'rcon auth lost',
      via: 'worker-rcon',
    });
    expect(redis.del).toHaveBeenCalledWith(RESULT_KEY);
  });

  it('returns worker_rejected when the result is valid JSON that fails the result schema', async () => {
    const redis = redisWith({
      [STATUS_KEY]: connected,
      [RESULT_KEY]: JSON.stringify({ ok: 'yes', request_id: 'req-1' }),
    });

    const result = await send(redis);

    expect(result).toMatchObject({
      attempted: true,
      ok: false,
      reason: 'worker_rejected',
      via: 'worker-rcon',
    });
    expect(result.attempted && !result.ok && result.detail).toBeTruthy();
  });

  it('answers an empty response string when a successful result carries none', async () => {
    const redis = redisWith({
      [STATUS_KEY]: connected,
      [RESULT_KEY]: JSON.stringify({
        ok: true,
        server_id: 'srv-1',
        request_id: 'req-1',
        completed_at: '2026-07-07T12:00:01.000Z',
        duration_ms: 3,
      }),
    });

    const result = await send(redis);

    expect(result).toMatchObject({ attempted: true, ok: true, response: '' });
  });

  it('treats a status snapshot that is not JSON as not connected and enqueues nothing', async () => {
    const redis = redisWith({ [STATUS_KEY]: 'connected' });

    const result = await send(redis);

    expect(result).toEqual({ attempted: false, reason: 'worker_not_connected' });
    expect(redis.xadd).not.toHaveBeenCalled();
  });

  it('reports worker_unavailable with the Redis error when the enqueue itself fails', async () => {
    const redis = redisWith({ [STATUS_KEY]: connected });
    redis.xadd.mockRejectedValueOnce(new Error('OOM command not allowed'));

    const result = await send(redis);

    expect(result).toEqual({
      attempted: false,
      reason: 'worker_unavailable',
      detail: 'OOM command not allowed',
    });
  });
});
