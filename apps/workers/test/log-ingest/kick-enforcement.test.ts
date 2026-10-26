import type { DatabaseClient } from '@squad/db';
import type { EventEnvelope } from '@squad/shared-types';
import type Redis from 'ioredis';
import IoRedis from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { describeIfRedis } from '../../../../packages/db/test/helpers/describe-if.js';

const mocks = vi.hoisted(() => ({ persistEventEnvelope: vi.fn(), publish: vi.fn() }));
vi.mock('../../src/log-ingest/event-store.js', () => ({
  persistEventEnvelope: mocks.persistEventEnvelope,
}));
vi.mock('../../src/log-ingest/publish.js', () => ({ publish: mocks.publish }));

import {
  announceEnforcementEvent,
  claimEnforcementCooldown,
  countKickAndCheckEscalation,
  enqueueKick,
  releaseKickCount,
} from '../../src/log-ingest/kick-enforcement.js';

const SERVER_ID = '019f7800-0000-7000-8000-000000000001';
const EVENT: EventEnvelope = {
  event_id: '019f7800-0000-7000-8000-000000000002',
  version: 1,
  type: 'banip.matched',
  server_id: SERVER_ID,
  ts: '2026-10-11T12:00:00.000Z',
  actor: { kind: 'system', id: null },
  correlation_id: null,
  payload: { rule_id: 'rule-1' },
};

beforeEach(() => {
  mocks.persistEventEnvelope.mockReset().mockResolvedValue({ eventId: EVENT.event_id });
  mocks.publish.mockReset().mockResolvedValue(undefined);
});

describe('claimEnforcementCooldown', () => {
  it('takes a 60 second NX claim and reports it taken', async () => {
    const redis = { set: vi.fn().mockResolvedValue('OK') };

    expect(await claimEnforcementCooldown(redis as unknown as Redis, 'cooldown:key')).toBe(true);
    expect(redis.set).toHaveBeenCalledWith('cooldown:key', '1', 'EX', 60, 'NX');
  });

  it('reports false while an earlier enforcement holds the claim', async () => {
    const redis = { set: vi.fn().mockResolvedValue(null) };

    expect(await claimEnforcementCooldown(redis as unknown as Redis, 'cooldown:key')).toBe(false);
  });
});

describe('releaseKickCount', () => {
  it('takes one count back and keeps a counter that is still positive', async () => {
    const redis = { decr: vi.fn().mockResolvedValue(2), del: vi.fn() };

    await releaseKickCount(redis as unknown as Redis, 'kicks:key');

    expect(redis.decr).toHaveBeenCalledWith('kicks:key');
    expect(redis.del).not.toHaveBeenCalled();
  });

  it('deletes a counter that reaches zero or went negative after its TTL ran out', async () => {
    for (const left of [0, -1]) {
      const redis = { decr: vi.fn().mockResolvedValue(left), del: vi.fn() };

      await releaseKickCount(redis as unknown as Redis, 'kicks:key');

      expect(redis.del).toHaveBeenCalledWith('kicks:key');
    }
  });
});

describeIfRedis('releaseKickCount (real Redis)', () => {
  let redis: Redis;
  const key = `kicks:release-test:${Date.now()}`;

  beforeAll(() => {
    redis = new IoRedis(process.env.TEST_REDIS_URL ?? (process.env.REDIS_URL as string));
  });

  afterAll(async () => {
    await redis.del(key);
    await redis.quit().catch(() => undefined);
  });

  it('counts back to zero without a negative counter, keeping the TTL while a count is left', async () => {
    await countKickAndCheckEscalation(redis, key);
    await countKickAndCheckEscalation(redis, key);

    await releaseKickCount(redis, key);
    expect(await redis.get(key)).toBe('1');
    expect(await redis.ttl(key)).toBeGreaterThan(0);

    await releaseKickCount(redis, key);
    expect(await redis.exists(key)).toBe(0);

    await releaseKickCount(redis, key);
    expect(await redis.exists(key)).toBe(0);
  });
});

describe('countKickAndCheckEscalation', () => {
  function redisCounting(count: number) {
    const chain = {
      incr: vi.fn().mockReturnThis(),
      expire: vi.fn().mockReturnThis(),
      exec: vi.fn().mockResolvedValue([[null, count]]),
    };
    return { chain, redis: { multi: vi.fn(() => chain) } as unknown as Redis };
  }

  it('counts the kick and arms the 10 minute window in one MULTI', async () => {
    const { chain, redis } = redisCounting(1);

    await countKickAndCheckEscalation(redis, 'kicks:player');

    expect(chain.incr).toHaveBeenCalledWith('kicks:player');
    expect(chain.expire).toHaveBeenCalledWith('kicks:player', 600, 'NX');
  });

  it.each([
    [1, false],
    [3, false],
    [4, true],
    [10, true],
  ])('treats kick number %i as escalated=%s', async (count, escalated) => {
    const { redis } = redisCounting(count);

    expect(await countKickAndCheckEscalation(redis, 'kicks:player')).toBe(escalated);
  });

  it('does not escalate when the transaction returns nothing', async () => {
    const redis = {
      multi: () => ({
        incr: vi.fn().mockReturnThis(),
        expire: vi.fn().mockReturnThis(),
        exec: vi.fn().mockResolvedValue(null),
      }),
    } as unknown as Redis;

    expect(await countKickAndCheckEscalation(redis, 'kicks:player')).toBe(false);
  });
});

describe('enqueueKick', () => {
  /** A worker-rcon stand-in: `answers[n]` is the stored result of the n-th queued command. */
  function redisAnswering(answers: Array<Record<string, unknown> | null>) {
    const results = new Map<string, string>();
    let queued = 0;
    return {
      xadd: vi.fn(async (_key: string, ...args: string[]) => {
        const request = JSON.parse(args[args.indexOf('request') + 1] ?? '{}');
        const answer = answers[queued++];
        if (answer) {
          results.set(
            `rcon:command-result:${request.request_id}`,
            JSON.stringify({
              server_id: SERVER_ID,
              request_id: request.request_id,
              completed_at: '2026-10-17T10:00:00.000Z',
              duration_ms: 1,
              ...answer,
            }),
          );
        }
        return '1-0';
      }),
      get: vi.fn(async (key: string) => results.get(key) ?? null),
    };
  }
  const kick = (redis: ReturnType<typeof redisAnswering>) =>
    enqueueKick(redis as never, SERVER_ID, '76561198000000001', 'Banned', 20);

  it('queues an AdminKick for the target on the server stream', async () => {
    const redis = redisAnswering([{ ok: true, response: '' }]);

    expect(await kick(redis)).toEqual({ enqueued: true, outcome: 'replied' });

    expect(redis.xadd.mock.calls[0]?.[0]).toBe(`rcon:commands:${SERVER_ID}`);
    const request = JSON.parse(redis.xadd.mock.calls[0]?.[6] as string);
    expect(request).toMatchObject({ command: 'AdminKick', args: ['76561198000000001', 'Banned'] });
  });

  it('reports not enqueued instead of throwing when Redis refuses the command', async () => {
    const redis = { xadd: vi.fn().mockRejectedValue(new Error('redis down')), get: vi.fn() };

    expect(await enqueueKick(redis, SERVER_ID, '76561198000000001', 'Banned', 20)).toEqual({
      enqueued: false,
      outcome: 'enqueue_failed',
    });
  });

  it('reports not enqueued for a reason too long for one RCON packet, without queuing it', async () => {
    const redis = { xadd: vi.fn(), get: vi.fn() };

    expect(
      await enqueueKick(redis, SERVER_ID, '76561198000000001', 'x'.repeat(2000), 20),
    ).toMatchObject({ enqueued: false });
    expect(redis.xadd).not.toHaveBeenCalled();
  });

  it('re-sends a kick dropped as stale once, under a derived request id (#192)', async () => {
    const redis = redisAnswering([
      { ok: false, error: 'stale' },
      { ok: true, response: '' },
    ]);

    expect(await kick(redis)).toEqual({ enqueued: true, outcome: 'replied' });

    const ids = redis.xadd.mock.calls.map(
      (call) => JSON.parse(call[6] as string).request_id as string,
    );
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(`${ids[0]}#1`);
  });

  it('reports a kick that stays undelivered as not enqueued so the cooldown can be released', async () => {
    const redis = redisAnswering([
      { ok: false, error: 'rcon not connected' },
      { ok: false, error: 'rcon not connected' },
    ]);

    expect(await kick(redis)).toEqual({ enqueued: false, outcome: 'not_sent' });
  });

  it('does not count a kick the game rejected as enqueued', async () => {
    const redis = redisAnswering([
      { ok: true, response: 'ERROR: Unable to find player with name or id (1)' },
    ]);

    expect(await kick(redis)).toEqual({ enqueued: false, outcome: 'rejected' });
    expect(redis.xadd).toHaveBeenCalledTimes(1);
  });

  it('never re-sends a kick that timed out on the socket, and still counts it as enqueued', async () => {
    const redis = redisAnswering([{ ok: false, error: 'rcon exec timeout: AdminKick 1 x' }]);

    expect(await kick(redis)).toEqual({ enqueued: true, outcome: 'indeterminate' });
    expect(redis.xadd).toHaveBeenCalledTimes(1);
  });

  it('records a kick the worker has not answered yet as pending, still enqueued', async () => {
    expect(await kick(redisAnswering([null]))).toEqual({ enqueued: true, outcome: 'pending' });
  });
});

describe('announceEnforcementEvent', () => {
  const db = {} as DatabaseClient;

  it('persists the event, publishes it and pushes a live-bus frame built from it', async () => {
    const redis = { publish: vi.fn().mockResolvedValue(1) };

    await announceEnforcementEvent(db, redis as unknown as Redis, EVENT, { ruleId: 'rule-1' });

    expect(mocks.persistEventEnvelope).toHaveBeenCalledWith(db, EVENT);
    expect(mocks.publish).toHaveBeenCalledWith(redis, EVENT);
    expect(redis.publish).toHaveBeenCalledWith(
      'live-bus',
      JSON.stringify({ type: 'banip.matched', ts: EVENT.ts, data: { ruleId: 'rule-1' } }),
    );
  });

  it('still publishes and pushes the live frame when persisting fails', async () => {
    mocks.persistEventEnvelope.mockRejectedValue(new Error('db down'));
    const redis = { publish: vi.fn().mockResolvedValue(1) };

    await announceEnforcementEvent(db, redis as unknown as Redis, EVENT, {});

    expect(mocks.publish).toHaveBeenCalledOnce();
    expect(redis.publish).toHaveBeenCalledOnce();
  });

  it('still pushes the live frame when publishing fails, and swallows a live-bus failure', async () => {
    mocks.publish.mockRejectedValue(new Error('redis down'));
    const redis = { publish: vi.fn().mockRejectedValue(new Error('redis down')) };

    await expect(
      announceEnforcementEvent(db, redis as unknown as Redis, EVENT, {}),
    ).resolves.toBeUndefined();
    expect(redis.publish).toHaveBeenCalledOnce();
  });
});
