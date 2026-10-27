import {
  RCON_COMMAND_SOURCE_FIELD,
  type RconJournalEvent,
  rconCommandDoneKey,
  rconCommandStream,
} from '@squad/shared-types';
import type Redis from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import { RconCommandQueue } from '../../src/rcon/commands.js';

/**
 * What the command queue adds to the RCON command journal (#185): the source of the stream entry
 * reaches the client, and a command the queue declines before the wire leaves one `refused` event
 * with the reason. What happens on the wire is the client's, see `client-journal.test.ts`.
 */

const NOW = Date.parse('2026-07-07T12:00:05.000Z');

function request(overrides: Record<string, unknown> = {}) {
  return {
    request_id: 'req-1',
    command: 'AdminKick',
    args: ['76561198000000001', 'racism'],
    actor_player_id: 'player-1',
    enqueued_at: '2026-07-07T12:00:00.000Z',
    ...overrides,
  };
}

function makeRedis(entry: string[], existing: Record<string, string> = {}) {
  return {
    xgroup: vi.fn().mockResolvedValue('OK'),
    xreadgroup: vi.fn().mockResolvedValueOnce([[rconCommandStream('srv-1'), [['1700-1', entry]]]]),
    xautoclaim: vi.fn().mockResolvedValue(['0-0', [], []]),
    get: vi.fn((key: string) => Promise.resolve(existing[key] ?? null)),
    set: vi.fn().mockResolvedValue('OK'),
    xack: vi.fn().mockResolvedValue(1),
  } as unknown as Redis;
}

function build(redis: Redis, execute = vi.fn().mockResolvedValue('Kicked')) {
  const events: RconJournalEvent[] = [];
  const queue = new RconCommandQueue({
    redis,
    log: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } as never,
    serverId: 'srv-1',
    execute,
    journal: async (event) => {
      events.push(event);
    },
    blockMs: 1,
    now: () => NOW,
  });
  return { queue, events, execute };
}

describe('RconCommandQueue journal', () => {
  it('hands the stream entry source, request id and actor to the executor', async () => {
    const redis = makeRedis([
      'request',
      JSON.stringify(request()),
      RCON_COMMAND_SOURCE_FIELD,
      'worker:clan-guard',
    ]);
    const { queue, execute, events } = build(redis);

    await queue.processOnce();

    expect(execute).toHaveBeenCalledWith('AdminKick 76561198000000001 racism', {
      requestId: 'req-1',
      source: 'worker:clan-guard',
      actorPlayerId: 'player-1',
    });
    expect(events).toEqual([]);
  });

  it('names an entry without a source legacy', async () => {
    const redis = makeRedis(['request', JSON.stringify(request({ actor_player_id: null }))]);
    const { queue, execute } = build(redis);

    await queue.processOnce();

    expect(execute).toHaveBeenCalledWith(expect.any(String), {
      requestId: 'req-1',
      source: 'legacy',
      actorPlayerId: null,
    });
  });

  it.each([
    ['stale', { enqueued_at: '2026-07-07T11:00:00.000Z' }, [], 'stale'],
    ['expired', {}, ['deadline_at', new Date(NOW - 1_000).toISOString()], 'expired'],
  ])(
    'journals a %s command as one refused event and never executes it',
    async (_name, over, extra, reason) => {
      const redis = makeRedis([
        'request',
        JSON.stringify(request(over)),
        RCON_COMMAND_SOURCE_FIELD,
        'api:moderation',
        ...extra,
      ]);
      const { queue, execute, events } = build(redis);

      await queue.processOnce();

      expect(execute).not.toHaveBeenCalled();
      expect(events).toEqual([
        {
          phase: 'refused',
          command: null,
          verb: 'AdminKick',
          requestId: 'req-1',
          source: 'api:moderation',
          actorPlayerId: 'player-1',
          reason,
        },
      ]);
    },
  );

  it('journals a redelivered command as a duplicate refusal', async () => {
    const redis = makeRedis(['request', JSON.stringify(request())], {
      [rconCommandDoneKey('req-1')]: '1',
    });
    const { queue, execute, events } = build(redis);

    await queue.processOnce();

    expect(execute).not.toHaveBeenCalled();
    expect(events.map((e) => [e.phase, e.reason, e.source])).toEqual([
      ['refused', 'duplicate', 'legacy'],
    ]);
  });

  it('journals a request the queue cannot build as invalid_request, once', async () => {
    const redis = makeRedis([
      'request',
      JSON.stringify(request({ args: ['Bob Smith', 'reason'] })),
      RCON_COMMAND_SOURCE_FIELD,
      'api:moderation',
    ]);
    const { queue, execute, events } = build(redis);

    await queue.processOnce();

    expect(execute).not.toHaveBeenCalled();
    expect(events.map((e) => [e.phase, e.reason, e.verb])).toEqual([
      ['refused', 'invalid_request', 'AdminKick'],
    ]);
  });

  it('adds no event of its own for a command that failed on the wire: the client reports that', async () => {
    const redis = makeRedis(['request', JSON.stringify(request())]);
    const { queue, events } = build(
      redis,
      vi.fn().mockRejectedValue(new Error('rcon socket closed')),
    );

    await queue.processOnce();

    expect(events).toEqual([]);
  });

  it('keeps working when the journal sink throws', async () => {
    const redis = makeRedis([
      'request',
      JSON.stringify(request({ enqueued_at: '2026-07-07T11:00:00.000Z' })),
    ]);
    const queue = new RconCommandQueue({
      redis,
      log: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } as never,
      serverId: 'srv-1',
      execute: vi.fn(),
      journal: async () => {
        throw new Error('redis down');
      },
      blockMs: 1,
      now: () => NOW,
    });

    await expect(queue.processOnce()).resolves.toBe(1);
  });
});
