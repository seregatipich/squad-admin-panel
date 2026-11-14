import type { RconQueueCommandName } from '@squad/shared-types';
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
      stage: 'not_sent',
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
  describe('game verdict and stage (#182, #192)', () => {
    const resultWith = (fields: Record<string, unknown>) =>
      redisWith({
        [STATUS_KEY]: connected,
        [RESULT_KEY]: JSON.stringify({
          server_id: 'srv-1',
          request_id: 'req-1',
          completed_at: '2026-07-07T12:00:01.000Z',
          duration_ms: 3,
          ...fields,
        }),
      });
    const sendCommand = (redis: Redis, command: RconQueueCommandName) =>
      sendRconCommandViaWorker(redis, {
        serverId: 'srv-1',
        command,
        args: ['1'],
        requestId: 'req-1',
        timeoutMs: 5_000,
        pollIntervalMs: 0,
      });

    it('turns a known rejection text into game_rejected with its code, not into success', async () => {
      const redis = resultWith({
        ok: true,
        response: 'ERROR: Unable to find player with name or id (1)',
      });

      expect(await sendCommand(redis, 'AdminKick')).toEqual({
        attempted: true,
        ok: false,
        requestId: 'req-1',
        reason: 'game_rejected',
        code: 'player_not_found',
        detail: 'ERROR: Unable to find player with name or id (1)',
        via: 'worker-rcon',
      });
    });

    it('keeps an unrecognised reply as success but marks the verdict unknown and the outcome unconfirmed', async () => {
      const redis = resultWith({ ok: true, response: 'Kicked player 3' });

      expect(await sendCommand(redis, 'AdminKick')).toMatchObject({
        ok: true,
        response: 'Kicked player 3',
        reply: { verdict: 'unknown' },
        outcome: 'unconfirmed',
      });
    });

    it.each([
      'AdminBan',
      'AdminBroadcast',
      'AdminChangeLayer',
      'AdminEndMatch',
      'AdminKick',
      'AdminReloadServerConfig',
      'AdminSetNextLayer',
      'AdminWarn',
    ] as const)('never calls an unrecognised reply to %s confirmed', async (command) => {
      const redis = resultWith({ ok: true, response: 'Done.' });

      expect(await sendCommand(redis, command)).toMatchObject({
        ok: true,
        outcome: 'unconfirmed',
      });
    });

    it.each([
      ['AdminBroadcast', 'Message broadcasted <panel capture test, ignore>'],
      ['AdminChangeLayer', 'Change layer to Chora_RAAS_v1'],
      ['AdminEndMatch', 'Match ended'],
      ['AdminReloadServerConfig', 'Reloading server config...'],
      ['AdminSetNextLayer', 'Set next layer to Gorodok_RAAS_v1'],
    ] as const)(
      'calls the success wording captured on Training for %s confirmed',
      async (command, response) => {
        const redis = resultWith({ ok: true, response });

        expect(await sendCommand(redis, command)).toMatchObject({
          ok: true,
          response,
          reply: { verdict: 'accepted' },
          outcome: 'confirmed',
        });
      },
    );

    it.each([
      [
        'AdminChangeLayer',
        'ERROR: Unable to change layer : layer Not Found : Nonexistent_Layer_v9',
      ],
      [
        'AdminSetNextLayer',
        'ERROR: Unable to set next layer : layer Not Found : Nonexistent_Layer_v9',
      ],
    ] as const)(
      'turns the unknown-layer reply to %s into game_rejected',
      async (command, response) => {
        const redis = resultWith({ ok: true, response });

        expect(await sendCommand(redis, command)).toMatchObject({
          ok: false,
          reason: 'game_rejected',
          code: 'layer_not_found',
          detail: response,
        });
      },
    );

    it('leaves the rejection of a live squad action to its route', async () => {
      const redis = resultWith({ ok: true, response: 'Player Id is incorrect' });

      expect(await sendCommand(redis, 'AdminForceTeamChangeById')).toMatchObject({
        ok: true,
        reply: { verdict: 'rejected', code: 'player_not_found' },
        outcome: 'rejected',
      });
    });

    it.each([
      ['stale', 'not_sent'],
      ['expired', 'not_sent'],
      ['rcon not connected', 'not_sent'],
      ['rcon exec timeout: AdminKick 1 x', 'indeterminate'],
      ['rcon socket closed', 'indeterminate'],
    ])(
      'tells whether the game can have seen a command that failed with %j',
      async (error, stage) => {
        const redis = resultWith({ ok: false, error });

        expect(await sendCommand(redis, 'AdminKick')).toMatchObject({
          ok: false,
          reason: 'worker_rejected',
          stage,
        });
      },
    );
  });
});
