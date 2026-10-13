import type { EventEnvelope } from '@squad/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { publish } from '../../src/log-ingest/publish.js';

const SERVER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const EVENT_ID = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff';

function makeEnvelope(overrides?: Partial<EventEnvelope>): EventEnvelope {
  return {
    event_id: EVENT_ID,
    version: 1,
    type: 'player.connected',
    server_id: SERVER_ID,
    ts: new Date().toISOString(),
    actor: { kind: 'system', id: null },
    correlation_id: null,
    payload: { name: 'TestPlayer', steam_id64: '76561198000000001' },
    ...overrides,
  };
}

/** The slice of ioredis `publish` uses; `alreadyPublished` is what `EXISTS` answers. */
function makeRedis(alreadyPublished = false) {
  return {
    exists: vi.fn().mockResolvedValue(alreadyPublished ? 1 : 0),
    set: vi.fn().mockResolvedValue('OK'),
    xadd: vi.fn().mockResolvedValue('0-1'),
  };
}

describe('publish', () => {
  it('XADDs to the per-server stream and records the dedup key on first call', async () => {
    const redis = makeRedis();
    await publish(redis as never, makeEnvelope());

    expect(redis.xadd).toHaveBeenCalledOnce();
    expect(redis.xadd.mock.calls[0]![0]).toBe(`events:server:${SERVER_ID}`);
    expect(redis.set).toHaveBeenCalledOnce();
    expect(redis.set.mock.calls[0]![0]).toContain(EVENT_ID);
  });

  it('skips XADD when the dedup key is already set (duplicate)', async () => {
    const redis = makeRedis(true);
    await publish(redis as never, makeEnvelope());

    expect(redis.exists).toHaveBeenCalledOnce();
    expect(redis.xadd).not.toHaveBeenCalled();
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('routes to events:global stream when server_id is null', async () => {
    const redis = makeRedis();
    await publish(redis as never, makeEnvelope({ server_id: null }));

    expect(redis.xadd.mock.calls[0]![0]).toBe('events:global');
  });

  it('uses MAXLEN ~ 10000 cap on XADD', async () => {
    const redis = makeRedis();
    await publish(redis as never, makeEnvelope());

    const xaddArgs = redis.xadd.mock.calls[0] as string[];
    expect(xaddArgs).toContain('MAXLEN');
    expect(xaddArgs).toContain('~');
    expect(xaddArgs).toContain('10000');
  });

  it('serializes the envelope as JSON under the "envelope" field', async () => {
    const redis = makeRedis();
    await publish(redis as never, makeEnvelope());

    const xaddArgs = redis.xadd.mock.calls[0] as string[];
    const envelopeIdx = xaddArgs.indexOf('envelope');
    expect(envelopeIdx).toBeGreaterThan(0);
    expect(JSON.parse(xaddArgs[envelopeIdx + 1] as string)).toMatchObject({ event_id: EVENT_ID });
  });

  it('sets the dedup key with an expiry', async () => {
    const redis = makeRedis();
    await publish(redis as never, makeEnvelope());

    const setArgs = redis.set.mock.calls[0] as unknown[];
    const exIdx = setArgs.indexOf('EX');
    expect(exIdx).toBeGreaterThan(0);
    expect(setArgs[exIdx + 1] as number).toBeGreaterThan(0);
  });

  it('sets the dedup key only after the XADD succeeded', async () => {
    const order: string[] = [];
    const redis = makeRedis();
    redis.xadd.mockImplementation(async () => {
      order.push('xadd');
      return '0-1';
    });
    redis.set.mockImplementation(async () => {
      order.push('set');
      return 'OK';
    });

    await publish(redis as never, makeEnvelope());

    expect(order).toEqual(['xadd', 'set']);
  });

  // Regression: the key used to be claimed before the XADD and released with a
  // DEL on failure; when Redis was down the DEL failed as well, the claim
  // survived and the replay of the line was skipped, losing the event for good.
  it('leaves no dedup key behind when XADD fails, so a replay can publish', async () => {
    const redis = makeRedis();
    redis.xadd.mockRejectedValueOnce(new Error('redis down'));

    await expect(publish(redis as never, makeEnvelope())).rejects.toThrow('redis down');
    expect(redis.set).not.toHaveBeenCalled();

    await publish(redis as never, makeEnvelope());
    expect(redis.xadd).toHaveBeenCalledTimes(2);
  });
});
