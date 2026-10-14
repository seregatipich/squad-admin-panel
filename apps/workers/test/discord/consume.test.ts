import pino from 'pino';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_DELIVERY_ATTEMPTS,
  NOTIFY_CONSUMER_GROUP,
  runNotifyLoop,
} from '../../src/discord/consume.js';
import { deliverEnvelope } from '../../src/discord/sender.js';

vi.mock('../../src/discord/sender.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/discord/sender.js')>();
  return { ...actual, deliverEnvelope: vi.fn() };
});

const deliverEnvelopeMock = vi.mocked(deliverEnvelope);

const EVENT_ID = '11111111-1111-1111-1111-111111111111';
const DEDUP_KEY = `dedup:${NOTIFY_CONSUMER_GROUP}:${EVENT_ID}`;
const ATTEMPTS_KEY = `discord:notify:attempts:${NOTIFY_CONSUMER_GROUP}:${EVENT_ID}`;
const DELIVERED = { sent: 1, failed: 0, unconfirmed: 0, rateLimited: 0 };
const FAILED = { sent: 0, failed: 1, unconfirmed: 0, rateLimited: 0 };

function envelopeJson(type: string, eventId = EVENT_ID): string {
  return JSON.stringify({
    event_id: eventId,
    version: 1,
    type,
    server_id: null,
    ts: '2026-07-14T00:00:00.000Z',
    actor: null,
    correlation_id: null,
    payload: type === 'server.crashed' ? { pid: null, reason: 'test', exit_code: 1 } : {},
  });
}

const ENVELOPE_JSON = envelopeJson('server.crashed');

beforeEach(() => {
  deliverEnvelopeMock.mockReset();
});

/**
 * An in-memory Redis for exactly the commands the notify loop issues. `read` is served by the one
 * XREADGROUP of the run and `claims` by its XAUTOCLAIM; `calls` records the order of the writes.
 */
function fakeRedis(opts: {
  read?: Array<[string, string[]]>;
  claims?: Array<[string, string[]]>;
  deliveries?: number;
}) {
  const calls: string[] = [];
  const store = new Map<string, string>();
  return {
    calls,
    store,
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    set: vi.fn(async (key: string, value: string) => {
      calls.push(`set:${key}`);
      store.set(key, value);
      return 'OK';
    }),
    xack: vi.fn(async (stream: string, _group: string, id: string) => {
      calls.push(`xack:${stream}:${id}`);
      return 1;
    }),
    incr: vi.fn(async (key: string) => {
      const next = Number(store.get(key) ?? '0') + 1;
      store.set(key, String(next));
      return next;
    }),
    expire: vi.fn(async () => 1),
    del: vi.fn(async (key: string) => (store.delete(key) ? 1 : 0)),
    xgroup: vi.fn(async () => 'OK'),
    xautoclaim: vi.fn(async () => ['0-0', opts.claims ?? [], []]),
    xpending: vi.fn(async (_stream: string, _group: string, id: string) => [
      [id, 'dead-consumer', 31_000, opts.deliveries ?? 1],
    ]),
    xadd: vi.fn(async () => '1-0'),
    xreadgroup: vi.fn(async () => (opts.read ? [['events:global', opts.read]] : null)),
  };
}

/** Runs the loop for one pass over `redis` and resolves once it has stopped. */
function runOnePass(redis: ReturnType<typeof fakeRedis>) {
  let checks = 0;
  return runNotifyLoop({
    // biome-ignore lint/suspicious/noExplicitAny: minimal fake redis matching only what consume.ts calls
    redis: redis as any,
    db: {} as never,
    encryptionKey: Buffer.alloc(32),
    fetchImpl: vi.fn(),
    sleep: vi.fn(async () => undefined),
    log: pino({ enabled: false }),
    panelBaseUrl: null,
    blockMs: 1,
    shouldStop: () => checks++ >= 1,
    discoverStreams: async () => ['events:global'],
  });
}

const ENTRY: Array<[string, string[]]> = [['1-0', ['envelope', ENVELOPE_JSON]]];

describe('runNotifyLoop', () => {
  it('acks and never delivers when the dedup key already exists (crash-after-send redelivery suppressed)', async () => {
    const redis = fakeRedis({ read: ENTRY });
    redis.store.set(DEDUP_KEY, '1');

    await runOnePass(redis);

    expect(deliverEnvelopeMock).not.toHaveBeenCalled();
    expect(redis.calls).toContain('xack:events:global:1-0');
  });

  it('delivers then SETs the dedup key then XACKs, in that order', async () => {
    deliverEnvelopeMock.mockResolvedValue(DELIVERED);
    const redis = fakeRedis({ read: ENTRY });

    await runOnePass(redis);

    expect(deliverEnvelopeMock).toHaveBeenCalledTimes(1);
    const setIdx = redis.calls.indexOf(`set:${DEDUP_KEY}`);
    expect(setIdx).toBeGreaterThanOrEqual(0);
    expect(redis.calls.indexOf('xack:events:global:1-0')).toBeGreaterThan(setIdx);
  });

  it('reports the delivery counters of each envelope', async () => {
    deliverEnvelopeMock.mockResolvedValue(DELIVERED);
    const onDelivery = vi.fn();

    await runNotifyLoop({
      // biome-ignore lint/suspicious/noExplicitAny: minimal fake redis matching only what consume.ts calls
      redis: fakeRedis({ read: ENTRY }) as any,
      db: {} as never,
      encryptionKey: Buffer.alloc(32),
      fetchImpl: vi.fn(),
      sleep: vi.fn(async () => undefined),
      log: pino({ enabled: false }),
      panelBaseUrl: null,
      blockMs: 1,
      shouldStop: (
        (checks = 0) =>
        () =>
          checks++ >= 1
      )(),
      discoverStreams: async () => ['events:global'],
      onDelivery,
    });

    expect(onDelivery).toHaveBeenCalledWith(DELIVERED);
  });

  it('does not ack when deliverEnvelope throws — the entry is left pending for redelivery', async () => {
    deliverEnvelopeMock.mockRejectedValue(new Error('db unreachable'));
    const redis = fakeRedis({ read: ENTRY });

    await runOnePass(redis);

    expect(redis.calls).not.toContain('xack:events:global:1-0');
  });

  it('acks a malformed envelope without invoking deliverEnvelope', async () => {
    const redis = fakeRedis({ read: [['1-0', ['envelope', '{not json']]] });

    await runOnePass(redis);

    expect(deliverEnvelopeMock).not.toHaveBeenCalled();
    expect(redis.calls).toContain('xack:events:global:1-0');
  });

  it('acks an event type Discord never renders without reading or writing a dedup key', async () => {
    const redis = fakeRedis({
      read: [['1-0', ['envelope', envelopeJson('rcon.players_polled', EVENT_ID)]]],
    });

    await runOnePass(redis);

    expect(deliverEnvelopeMock).not.toHaveBeenCalled();
    expect(redis.get).not.toHaveBeenCalled();
    expect(redis.calls.filter((call) => call.startsWith('set:'))).toEqual([]);
    expect(redis.calls).toContain('xack:events:global:1-0');
  });

  it('dead-letters a reclaimed entry whose processing keeps throwing instead of retrying it forever', async () => {
    deliverEnvelopeMock.mockRejectedValue(new Error('db connection lost'));
    const redis = fakeRedis({ claims: ENTRY, deliveries: MAX_DELIVERY_ATTEMPTS });

    await runOnePass(redis);

    expect(redis.xadd).toHaveBeenCalledWith(
      'events:dlq',
      'MAXLEN',
      '~',
      expect.any(Number),
      '*',
      ...['stream', 'events:global', 'group', NOTIFY_CONSUMER_GROUP, 'entry_id', '1-0'],
      ...['deliveries', String(MAX_DELIVERY_ATTEMPTS), 'reason', 'db connection lost'],
      'dead_lettered_at',
      expect.any(String),
      'fields',
      JSON.stringify(['envelope', ENVELOPE_JSON]),
    );
    expect(redis.calls).toContain('xack:events:global:1-0');
  });
});

describe('runNotifyLoop — failed webhook deliveries (#879)', () => {
  it('leaves the entry pending and sets no dedup key when a webhook delivery failed', async () => {
    deliverEnvelopeMock.mockResolvedValue(FAILED);
    const redis = fakeRedis({ read: ENTRY });

    await runOnePass(redis);

    expect(redis.calls).not.toContain('xack:events:global:1-0');
    expect(redis.calls).not.toContain(`set:${DEDUP_KEY}`);
    expect(redis.store.get(ATTEMPTS_KEY)).toBe('1');
  });

  it('acks a still-failing entry once it has used up every delivery attempt', async () => {
    deliverEnvelopeMock.mockResolvedValue(FAILED);
    const redis = fakeRedis({ read: ENTRY });
    redis.store.set(ATTEMPTS_KEY, String(MAX_DELIVERY_ATTEMPTS - 1));

    await runOnePass(redis);

    expect(redis.calls).toContain('xack:events:global:1-0');
    expect(redis.calls).toContain(`set:${DEDUP_KEY}`);
    expect(redis.store.has(ATTEMPTS_KEY)).toBe(false);
  });

  it('forgets the attempt counter once a retry delivers', async () => {
    deliverEnvelopeMock.mockResolvedValue(DELIVERED);
    const redis = fakeRedis({ read: ENTRY });
    redis.store.set(ATTEMPTS_KEY, '3');

    await runOnePass(redis);

    expect(redis.store.has(ATTEMPTS_KEY)).toBe(false);
    expect(redis.calls).toContain('xack:events:global:1-0');
  });

  it('hands deliverEnvelope a per-webhook ledger so a retry never re-posts to a webhook that already got the embed', async () => {
    deliverEnvelopeMock.mockImplementation(async (_deps, _envelope, ledger) => {
      await ledger?.markDelivered('wh-1');
      expect(await ledger?.isDelivered('wh-1')).toBe(true);
      expect(await ledger?.isDelivered('wh-2')).toBe(false);
      return { sent: 1, failed: 1, unconfirmed: 0, rateLimited: 0 };
    });
    const redis = fakeRedis({ read: ENTRY });

    await runOnePass(redis);

    expect(deliverEnvelopeMock).toHaveBeenCalledTimes(1);
    expect(redis.store.has(`${DEDUP_KEY}:wh-1`)).toBe(true);
  });
});
