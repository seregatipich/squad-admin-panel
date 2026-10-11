import { DEDUP_KEY, DEDUP_TTL_SECONDS, type EventEnvelope } from '@squad/shared-types';
import { describe, expect, it, vi } from 'vitest';
import {
  EVENT_STREAM_MAXLEN,
  publishEnvelope,
  publishEnvelopeOnce,
} from '../src/publish-envelope.js';

const SERVER_ID = '22222222-2222-2222-2222-222222222222';
const GLOBAL_ENVELOPE: EventEnvelope = {
  event_id: '11111111-1111-1111-1111-111111111111',
  version: 1,
  type: 'bansync.completed',
  server_id: null,
  ts: '2026-07-14T00:00:00.000Z',
  actor: { kind: 'system', id: 'ban-sync' },
  correlation_id: null,
  payload: { added: 1 },
};
const SERVER_ENVELOPE: EventEnvelope = { ...GLOBAL_ENVELOPE, server_id: SERVER_ID };

function fakeRedis() {
  return {
    xadd: vi.fn().mockResolvedValue('1-0'),
    exists: vi.fn().mockResolvedValue(0),
    set: vi.fn().mockResolvedValue('OK'),
  };
}

describe('publishEnvelope', () => {
  it('appends a server event to its capped per-server stream', async () => {
    const redis = fakeRedis();

    await publishEnvelope(redis, SERVER_ENVELOPE);

    expect(redis.xadd).toHaveBeenCalledWith(
      `events:server:${SERVER_ID}`,
      'MAXLEN',
      '~',
      String(EVENT_STREAM_MAXLEN),
      '*',
      'envelope',
      JSON.stringify(SERVER_ENVELOPE),
    );
    expect(EVENT_STREAM_MAXLEN).toBe(10_000);
  });

  it('appends an event without a server to the global stream', async () => {
    const redis = fakeRedis();

    await publishEnvelope(redis, GLOBAL_ENVELOPE);

    expect(redis.xadd.mock.calls[0]?.[0]).toBe('events:global');
  });

  it('propagates an XADD failure', async () => {
    const redis = fakeRedis();
    redis.xadd.mockRejectedValue(new Error('redis down'));

    await expect(publishEnvelope(redis, GLOBAL_ENVELOPE)).rejects.toThrow('redis down');
  });
});

describe('publishEnvelopeOnce', () => {
  const dedupKey = DEDUP_KEY('producer:v1', GLOBAL_ENVELOPE.event_id);

  it('publishes first and records the dedup key only afterwards', async () => {
    const redis = fakeRedis();
    const order: string[] = [];
    redis.xadd.mockImplementation(async () => {
      order.push('xadd');
    });
    redis.set.mockImplementation(async () => {
      order.push('set');
    });

    await publishEnvelopeOnce(redis, GLOBAL_ENVELOPE, 'producer:v1');

    expect(order).toEqual(['xadd', 'set']);
    expect(redis.exists).toHaveBeenCalledWith(dedupKey);
    expect(redis.set).toHaveBeenCalledWith(dedupKey, '1', 'EX', DEDUP_TTL_SECONDS);
  });

  it('skips an envelope the group already published', async () => {
    const redis = fakeRedis();
    redis.exists.mockResolvedValue(1);

    await publishEnvelopeOnce(redis, GLOBAL_ENVELOPE, 'producer:v1');

    expect(redis.xadd).not.toHaveBeenCalled();
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('leaves no dedup key behind when the XADD fails, so a retry publishes', async () => {
    const redis = fakeRedis();
    redis.xadd.mockRejectedValueOnce(new Error('redis blip'));

    await expect(publishEnvelopeOnce(redis, GLOBAL_ENVELOPE, 'producer:v1')).rejects.toThrow(
      'redis blip',
    );
    expect(redis.set).not.toHaveBeenCalled();

    await publishEnvelopeOnce(redis, GLOBAL_ENVELOPE, 'producer:v1');
    expect(redis.xadd).toHaveBeenCalledTimes(2);
    expect(redis.set).toHaveBeenCalledTimes(1);
  });

  it('keeps dedup keys of different producer groups apart', async () => {
    const redis = fakeRedis();

    await publishEnvelopeOnce(redis, GLOBAL_ENVELOPE, 'other:v1');

    expect(redis.exists).toHaveBeenCalledWith(DEDUP_KEY('other:v1', GLOBAL_ENVELOPE.event_id));
  });
});
