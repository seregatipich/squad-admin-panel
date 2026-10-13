import { randomUUID } from 'node:crypto';
import { discoverEventStreams, ensureConsumerGroup } from '@squad/worker-kit';
import Redis from 'ioredis';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { describeIfRedis } from '../../../../packages/db/test/helpers/describe-if.js';

const TEST_REDIS_URL =
  process.env.TEST_REDIS_URL ?? process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';

/**
 * Regression for #16: the RNSquadJS sidecar in shadow mode writes a copy of every event to
 * `events:server:<id>:shadow`. That key matches the `events:server:*` SCAN pattern, so the
 * consumers used to read the shadow copy as a live stream and act on every event twice.
 */
describeIfRedis('event stream helpers (real Redis)', () => {
  let redis: Redis;
  let serverId: string;

  beforeEach(() => {
    redis = new Redis(TEST_REDIS_URL, { lazyConnect: false, maxRetriesPerRequest: 1 });
    serverId = randomUUID();
  });

  afterEach(async () => {
    await redis.del(`events:server:${serverId}`, `events:server:${serverId}:shadow`);
    await redis.quit();
  });

  it('discovers events:global and the live per-server stream', async () => {
    await redis.xadd(`events:server:${serverId}`, '*', 'envelope', '{}');

    const streams = await discoverEventStreams(redis);

    expect(streams).toContain('events:global');
    expect(streams).toContain(`events:server:${serverId}`);
  });

  it('never discovers the sidecar shadow stream', async () => {
    await redis.xadd(`events:server:${serverId}`, '*', 'envelope', '{}');
    await redis.xadd(`events:server:${serverId}:shadow`, '*', 'envelope', '{}');

    const streams = await discoverEventStreams(redis);

    expect(streams).toContain(`events:server:${serverId}`);
    expect(streams.filter((stream) => stream.endsWith(':shadow'))).toEqual([]);
  });

  it('creates a consumer group once and tolerates the group already existing', async () => {
    const stream = `events:server:${serverId}`;
    await redis.xadd(stream, '*', 'envelope', '{}');

    await ensureConsumerGroup(redis, stream, 'g:v1');
    await expect(ensureConsumerGroup(redis, stream, 'g:v1')).resolves.toBeUndefined();

    const groups = (await redis.xinfo('GROUPS', stream)) as unknown[][];
    expect(groups).toHaveLength(1);
  });
});
