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
 * Real Redis, real dispatch loop — this suite exercises the automation wiring
 * (envelope parsing, dedup by `event_id`) end to end, not mocks: XADD onto an
 * event stream, run `runDispatchLoop`, and observe which envelopes reach the
 * `onEnvelope` hook. The loop mechanics (group creation, reclaim, NOGROUP
 * recovery) are covered where they live, in `@squad/worker-kit`.
 */
describeIfRedis('automation dispatch loop (integration)', () => {
  let redis: Redis | null = null;
  let stop: (() => void) | null = null;
  let loop: Promise<void> | null = null;
  let stream: string | null = null;

  afterEach(async () => {
    stop?.();
    await loop?.catch(() => undefined);
    if (stream) await redis?.del(stream).catch(() => undefined);
    await redis?.quit().catch(() => undefined);
    redis = null;
    stop = null;
    loop = null;
    stream = null;
  });

  function makeEnvelope(): EventEnvelope {
    return {
      event_id: randomUUID(),
      version: 1,
      type: 'player.connected',
      server_id: null,
      ts: new Date().toISOString(),
      actor: { kind: 'system', id: null },
      correlation_id: null,
      payload: { name: 'IntegrationPlayer', steam_id64: '76561198000000001' },
    };
  }

  /** Starts the loop on this test's own stream and returns what the hook received. */
  async function startLoop(): Promise<{ received: EventEnvelope[]; stream: string }> {
    redis = new Redis(TEST_REDIS_URL, { maxRetriesPerRequest: null });
    const group = `test-group-${randomUUID()}`;
    // Each test gets its own stream: `events:global` is shared with every
    // other suite (and every other concurrent `pnpm test:cov` worker) on the
    // same Redis db, so a unique group name alone cannot stop a foreign
    // envelope XADDed by someone else from being delivered here first.
    const own = `events:test:${randomUUID()}`;
    stream = own;
    // Create the group before anything is pushed, so the loop's own
    // (idempotent) group creation cannot race against the XADD.
    await ensureConsumerGroup(redis, own, group);
    const received: EventEnvelope[] = [];
    let stopped = false;
    stop = () => {
      stopped = true;
    };
    loop = runDispatchLoop({
      redis,
      log: pino({ level: 'silent' }),
      group,
      consumer: `test-consumer-${randomUUID()}`,
      blockMs: 200,
      onEnvelope: async (envelope) => {
        received.push(envelope);
      },
      shouldStop: () => stopped,
      discoverStreams: async () => [own],
    });
    return { received, stream: own };
  }

  async function pollUntil(predicate: () => boolean, timeoutMs = 10_000): Promise<void> {
    const start = Date.now();
    while (!predicate()) {
      if (Date.now() - start > timeoutMs) throw new Error('pollUntil: timed out');
      await sleep(50);
    }
  }

  it('delivers the exact envelope pushed onto the stream to the hook', async () => {
    const { received, stream: own } = await startLoop();

    const envelope = makeEnvelope();
    await (redis as Redis).xadd(own, '*', 'envelope', JSON.stringify(envelope));

    await pollUntil(() => received.length === 1);
    expect(received[0]).toEqual(envelope);
  });

  it('hands an event_id to the hook once even when the stream carries it twice', async () => {
    const { received, stream: own } = await startLoop();

    const envelope = makeEnvelope();
    await (redis as Redis).xadd(own, '*', 'envelope', JSON.stringify(envelope));
    await pollUntil(() => received.length === 1);
    await (redis as Redis).xadd(own, '*', 'envelope', JSON.stringify(envelope));
    const marker = makeEnvelope();
    await (redis as Redis).xadd(own, '*', 'envelope', JSON.stringify(marker));

    await pollUntil(() => received.length === 2);
    expect(received).toEqual([envelope, marker]);
  });
});
