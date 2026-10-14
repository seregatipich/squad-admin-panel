import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { EventEnvelope } from '@squad/shared-types';
import { ensureConsumerGroup } from '@squad/worker-kit';
import Redis from 'ioredis';
import pino from 'pino';
import { afterEach, expect, it } from 'vitest';
import { describeIfRedis } from '../../../../packages/db/test/helpers/describe-if.js';
import { runDispatchLoop } from '../../src/automation/dispatch.js';

// Derive the endpoint instead of hardcoding it: the self-hosted CI runner maps
// redis to a dynamic host port, so `127.0.0.1:6379` is ECONNREFUSED there and
// every test in this file times out. Same fix the worker contract harness
// carries for #203 (`apps/workers/test/_shared/contract.ts`). Isolated on db 14;
// the literal is only a developer-machine fallback.
const TEST_REDIS_DB = process.env.TEST_REDIS_DB ?? '14';
const TEST_REDIS_URL = `${(
  process.env.TEST_REDIS_URL ?? process.env.REDIS_URL ?? 'redis://127.0.0.1:6379'
).replace(/\/\d+$/, '')}/${TEST_REDIS_DB}`;

/**
 * Real Redis, real dispatch loop — this suite exercises the wiring end to end,
 * not mocks: XADD onto an event stream, run `runDispatchLoop`, and observe
 * which envelopes reach the `onEnvelope` hook.
 */
describeIfRedis('automation dispatch loop (integration)', () => {
  let redis: Redis | null = null;
  let stop: (() => void) | null = null;
  let loop: Promise<void> | null = null;

  let stream: string | null = null;
  let extraStreams: string[] = [];

  afterEach(async () => {
    stop?.();
    await loop?.catch(() => undefined);
    for (const key of [stream, ...extraStreams]) {
      if (key) await redis?.del(key).catch(() => undefined);
    }
    extraStreams = [];
    await redis?.quit().catch(() => undefined);
    redis = null;
    stop = null;
    loop = null;
    stream = null;
  });

  function startLoop(
    group: string,
    streamName: string,
    onEnvelope: (envelope: EventEnvelope) => Promise<void>,
    discoverStreams: () => Promise<string[]> = async () => [streamName],
    streamRefreshMs?: number,
  ) {
    let stopped = false;
    stop = () => {
      stopped = true;
    };
    loop = runDispatchLoop({
      redis: redis as Redis,
      log: pino({ level: 'silent' }),
      group,
      consumer: `test-consumer-${randomUUID()}`,
      blockMs: 200,
      onEnvelope,
      shouldStop: () => stopped,
      // Pin discovery to this test's own stream so a concurrent process
      // XADDing to the shared `events:global` stream (e.g. another
      // `pnpm test:cov` worker) can never have its envelope delivered here.
      discoverStreams,
      streamRefreshMs,
    });
  }

  function makeEnvelope(overrides?: Partial<EventEnvelope>): EventEnvelope {
    return {
      event_id: randomUUID(),
      version: 1,
      type: 'player.connected',
      server_id: null,
      ts: new Date().toISOString(),
      actor: { kind: 'system', id: null },
      correlation_id: null,
      payload: { name: 'IntegrationPlayer', steam_id64: '76561198000000001' },
      ...overrides,
    };
  }

  /** Collects every envelope the loop hands to its hook. */
  function collector() {
    const received: EventEnvelope[] = [];
    return {
      received,
      onEnvelope: async (envelope: EventEnvelope) => {
        received.push(envelope);
      },
    };
  }

  async function pollUntil(predicate: () => boolean, timeoutMs = 10_000): Promise<void> {
    const start = Date.now();
    while (!predicate()) {
      if (Date.now() - start > timeoutMs) throw new Error('pollUntil: timed out');
      await sleep(50);
    }
  }

  it('delivers the exact envelope pushed onto the stream to the hook', async () => {
    redis = new Redis(TEST_REDIS_URL, { maxRetriesPerRequest: null });
    const group = `test-group-${randomUUID()}`;
    // Each test gets its own stream: `events:global` is shared with every
    // other suite (and every other concurrent `pnpm test:cov` worker) on the
    // same Redis db, so a unique group name alone cannot stop a foreign
    // envelope XADDed by someone else from being delivered here first.
    stream = `events:test:${randomUUID()}`;
    // Create the consumer group before anything is pushed, so the dispatch
    // loop's own (idempotent) group creation can't race against the XADD
    // below.
    await ensureConsumerGroup(redis, stream, group);
    const { received, onEnvelope } = collector();
    startLoop(group, stream, onEnvelope);

    const envelope = makeEnvelope();
    await redis.xadd(stream, '*', 'envelope', JSON.stringify(envelope));

    await pollUntil(() => received.length === 1);
    expect(received[0]).toEqual(envelope);
  });

  // #60: the very first discovery of a fresh consumer group starts at '$' so a
  // first deploy does not replay the stream's history into the automations.
  it('does not replay history already in a stream at the first discovery', async () => {
    redis = new Redis(TEST_REDIS_URL, { maxRetriesPerRequest: null });
    const group = `test-group-${randomUUID()}`;
    stream = `events:test:${randomUUID()}`;
    await redis.xadd(stream, '*', 'envelope', JSON.stringify(makeEnvelope()));
    const { received, onEnvelope } = collector();
    startLoop(group, stream, onEnvelope);
    await sleep(600);

    const live = makeEnvelope();
    await redis.xadd(stream, '*', 'envelope', JSON.stringify(live));

    await pollUntil(() => received.length === 1);
    await sleep(300);
    expect(received).toEqual([live]);
  });

  // #60 finding 1291: groups were created at '$' after SCAN found a stream, so
  // the XADD that created a new server's stream (and anything before the next
  // poll) was never delivered.
  it('delivers the first events of a stream that appears while the loop runs', async () => {
    redis = new Redis(TEST_REDIS_URL, { maxRetriesPerRequest: null });
    const group = `test-group-${randomUUID()}`;
    const anchor = `events:test:${randomUUID()}`;
    stream = `events:test:${randomUUID()}`;
    extraStreams = [anchor];
    let streamExists = false;
    const { received, onEnvelope } = collector();
    startLoop(
      group,
      stream,
      onEnvelope,
      async () => (streamExists ? [anchor, stream as string] : [anchor]),
      100,
    );
    await sleep(400);

    const first = makeEnvelope();
    await redis.xadd(stream, '*', 'envelope', JSON.stringify(first));
    streamExists = true;

    await pollUntil(() => received.length === 1);
    expect(received[0]).toEqual(first);
  });

  it('keeps reading after a known stream is deleted and re-created', async () => {
    redis = new Redis(TEST_REDIS_URL, { maxRetriesPerRequest: null });
    const group = `test-group-${randomUUID()}`;
    stream = `events:test:${randomUUID()}`;
    await ensureConsumerGroup(redis, stream, group);
    const { received, onEnvelope } = collector();
    startLoop(group, stream, onEnvelope);
    const before = makeEnvelope();
    await redis.xadd(stream, '*', 'envelope', JSON.stringify(before));
    await pollUntil(() => received.length === 1);

    // DEL drops the stream and its group; the next XADD re-creates a bare stream.
    await redis.del(stream);
    const after = makeEnvelope();
    await redis.xadd(stream, '*', 'envelope', JSON.stringify(after));

    await pollUntil(() => received.length === 2);
    expect(received[1]).toEqual(after);
  });
});
