import type { DatabaseClient } from '@squad/db';
import type { EventEnvelope } from '@squad/shared-types';
import type Redis from 'ioredis';
import { beforeEach, describe, expect, it, vi } from 'vitest';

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
  it('queues an AdminKick for the target on the server stream', async () => {
    const redis = { xadd: vi.fn().mockResolvedValue('1-0') };

    expect(await enqueueKick(redis, SERVER_ID, '76561198000000001', 'Banned')).toBe(true);

    expect(redis.xadd.mock.calls[0]?.[0]).toBe(`rcon:commands:${SERVER_ID}`);
    const request = JSON.parse(redis.xadd.mock.calls[0]?.[6]);
    expect(request).toMatchObject({ command: 'AdminKick', args: ['76561198000000001', 'Banned'] });
  });

  it('reports false instead of throwing when Redis refuses the command', async () => {
    const redis = { xadd: vi.fn().mockRejectedValue(new Error('redis down')) };

    expect(await enqueueKick(redis, SERVER_ID, '76561198000000001', 'Banned')).toBe(false);
  });

  it('reports false for a reason too long for one RCON packet, without queuing it', async () => {
    const redis = { xadd: vi.fn() };

    expect(await enqueueKick(redis, SERVER_ID, '76561198000000001', 'x'.repeat(2000))).toBe(false);
    expect(redis.xadd).not.toHaveBeenCalled();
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
