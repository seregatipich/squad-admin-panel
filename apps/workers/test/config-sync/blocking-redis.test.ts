import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfRedis } from '../../../../packages/db/test/helpers/describe-if.js';
import { duplicateForBlockingRead } from '../../src/config-sync/blocking-redis.js';

const BLOCK_MS = 600;
const SHORT_COMMAND_TIMEOUT_MS = 200;

describeIfRedis('duplicateForBlockingRead', () => {
  const stream = `test:config-sync:blocking:${randomUUID()}`;
  const group = 'config-sync';
  const mainClient = new Redis(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379', {
    maxRetriesPerRequest: null,
    commandTimeout: SHORT_COMMAND_TIMEOUT_MS,
  });

  beforeAll(async () => {
    await mainClient.xgroup('CREATE', stream, group, '0', 'MKSTREAM');
  });

  afterAll(async () => {
    await mainClient.del(stream);
    await mainClient.quit();
  });

  function idleBlockingRead(client: Redis) {
    return client.xreadgroup(
      'GROUP',
      group,
      'c',
      'COUNT',
      50,
      'BLOCK',
      BLOCK_MS,
      'STREAMS',
      stream,
      '>',
    );
  }

  it('reproduces the bug: an idle blocking read on a short-commandTimeout client times out', async () => {
    await expect(idleBlockingRead(mainClient)).rejects.toThrow(/Command timed out/);
  });

  it('lets an idle blocking read run to the end of its block window and return null', async () => {
    const streamRedis = duplicateForBlockingRead(mainClient, BLOCK_MS);
    try {
      await expect(idleBlockingRead(streamRedis)).resolves.toBeNull();
    } finally {
      await streamRedis.quit();
    }
  });
});
