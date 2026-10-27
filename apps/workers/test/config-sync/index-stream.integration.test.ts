import { randomUUID } from 'node:crypto';
import { runWorker, startWorker, type WorkerSpec } from '@squad/worker-kit';
import Redis from 'ioredis';
import { afterAll, beforeAll, expect, it, type MockInstance, vi } from 'vitest';
import { describeIfRedis } from '../../../../packages/db/test/helpers/describe-if.js';

/**
 * The stream consumer of `index.ts` against a real Redis: poison entries are
 * dropped instead of blocking the stream, a failing delivery stays pending and
 * is reclaimed (XAUTOCLAIM) once its backoff has passed, and an `unreachable`
 * result is retried the same way. Postgres, the bridge and the syncer are
 * replaced; `delivery.integration.test.ts` covers the durable-outbox half with
 * a real database.
 */
const STREAM_PREFIX = 'events:admins-cfg-sync:';
const GROUP = 'config-sync';

const poisonServer = randomUUID();
const failingServer = randomUUID();
const unreachableServer = randomUUID();
const batchServer = randomUUID();
const serverIds = [poisonServer, failingServer, unreachableServer, batchServer];

const harness = vi.hoisted(() => ({
  log: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
  sync: vi.fn(),
  servers: [] as Array<{ id: string }>,
}));

vi.mock('@squad/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@squad/db')>()),
  createDatabaseClient: vi.fn(() => ({
    select: vi.fn(() => ({
      from: vi.fn(() => ({ where: vi.fn(async () => harness.servers) })),
    })),
    $client: { end: vi.fn().mockResolvedValue(undefined) },
  })),
  relayAdminsCfgSyncOutbox: vi.fn(async () => ({ relayed: 0 })),
}));
// Only the entry is captured: the runner itself is the real one, started below.
vi.mock('@squad/worker-kit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@squad/worker-kit')>()),
  runWorker: vi.fn(),
}));
vi.mock('@squad/bridge-client', () => ({
  BridgeClient: vi.fn(function BridgeClient() {
    return {
      connect: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));
vi.mock('@squad/shared-config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@squad/shared-config')>()),
  startHeartbeat: vi.fn(() => vi.fn()),
}));
vi.mock('../../src/config-sync/syncer.js', () => ({
  syncServerAdminsCfg: vi.fn(),
  withAdminsCfgSyncLease: vi.fn(async (ctx, serverId, work) =>
    work({
      db: ctx.db,
      sync: (options: unknown) => harness.sync(serverId, options),
    }),
  ),
}));

describeIfRedis('config-sync stream consumer against Redis', () => {
  let redis: Redis;
  let exitSpy: MockInstance<typeof process.exit>;

  const stream = (serverId: string) => `${STREAM_PREFIX}${serverId}`;
  const inSync = { state: 'in_sync', groupsCount: 0, adminsCount: 0 };

  async function pending(serverId: string): Promise<number> {
    const summary = (await redis.xpending(stream(serverId), GROUP)) as [number, ...unknown[]];
    return summary[0];
  }

  async function settled(serverId: string): Promise<boolean> {
    return (await redis.xlen(stream(serverId))) === 0 && (await pending(serverId)) === 0;
  }

  async function waitUntil(predicate: () => Promise<boolean> | boolean, timeoutMs = 8000) {
    // performance.now(): Date is faked in this file.
    const deadline = performance.now() + timeoutMs;
    while (!(await predicate())) {
      if (performance.now() > deadline) throw new Error('condition not met in time');
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  const syncCallsFor = (serverId: string) =>
    harness.sync.mock.calls.filter(([id]) => id === serverId);

  beforeAll(async () => {
    process.env.DATABASE_URL = 'postgres://localhost/test';
    process.env.PANEL_BRIDGE_SOCKET = '/tmp/fake.sock';
    process.env.ADMINS_CFG_DRIFT_INTERVAL_MS = '3600000';
    process.env.ADMINS_CFG_RELAY_INTERVAL_MS = '3600000';
    process.env.ADMINS_CFG_RECLAIM_INTERVAL_MS = '100';
    process.env.ADMINS_CFG_RECLAIM_MIN_IDLE_MS = '100';
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    redis = new Redis(process.env.REDIS_URL as string, { maxRetriesPerRequest: null });
    harness.servers = serverIds.map((id) => ({ id }));
    harness.sync.mockResolvedValue(inSync);
    // The failure backoff reads Date.now(); only the clock is faked so Redis I/O is untouched.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    await import('../../src/config-sync/index.js');
    const spec = vi.mocked(runWorker).mock.calls.at(-1)?.[0] as WorkerSpec;
    await startWorker({ ...spec, log: harness.log as never });
    await waitUntil(async () => (await redis.exists(stream(unreachableServer))) === 1);
  });

  afterAll(async () => {
    vi.useRealTimers();
    process.emit('SIGTERM', 'SIGTERM');
    // Shutdown quits the blocking-read connection, which can take up to the block window.
    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(0), { timeout: 15_000 });
    await redis.del(...serverIds.map(stream));
    await redis.quit();
    exitSpy.mockRestore();
    process.removeAllListeners('SIGTERM');
    process.removeAllListeners('SIGINT');
  }, 25_000);

  it('creates the consumer group of every live server on start', async () => {
    for (const serverId of serverIds) {
      const groups = (await redis.xinfo('GROUPS', stream(serverId))) as unknown[][];
      expect(groups.some((group) => group.includes(GROUP))).toBe(true);
    }
  });

  it('drops poison entries instead of letting them block the stream, then keeps delivering', async () => {
    const key = stream(poisonServer);
    await redis.xadd(key, '*', 'unrelated', 'field');
    await redis.xadd(key, '*', 'event', '{not json');
    await redis.xadd(key, '*', 'event', 'null');
    await redis.xadd(key, '*', 'event', JSON.stringify([1, 2]));
    await redis.xadd(key, '*', 'event', JSON.stringify({ _outbox_id: 'not-a-uuid' }));
    await redis.xadd(key, '*', 'event', JSON.stringify({ _outbox_id: 42 }));

    await waitUntil(() => settled(poisonServer));
    expect(syncCallsFor(poisonServer)).toEqual([]);
    expect(harness.log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ serverId: poisonServer }),
      'malformed admins-cfg-sync event',
    );
    expect(harness.log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ serverId: poisonServer }),
      'invalid outbox id',
    );

    await redis.xadd(key, '*', 'event', JSON.stringify({ reason: 'role_changed' }));
    await waitUntil(() => settled(poisonServer));

    expect(syncCallsFor(poisonServer)).toEqual([
      [
        poisonServer,
        expect.objectContaining({ reason: 'role_changed', forceWrite: false, actorPlayerId: null }),
      ],
    ]);
  });

  it('keeps a failing delivery pending and replays it by reclaim once the failure backoff has passed', async () => {
    harness.sync.mockImplementation(async (serverId: string) => {
      if (serverId === failingServer && syncCallsFor(failingServer).length === 1) {
        throw new Error('bridge exploded');
      }
      return inSync;
    });
    const key = stream(failingServer);

    await redis.xadd(key, '*', 'event', JSON.stringify({ reason: 'force_sync' }));

    await waitUntil(() => syncCallsFor(failingServer).length === 1);
    await waitUntil(() =>
      harness.log.error.mock.calls.some(([, message]) => message === 'admins.cfg sync failed'),
    );
    expect(await pending(failingServer)).toBe(1);
    expect(await redis.xlen(key)).toBe(1);

    // Inside the backoff the entry is neither re-read nor reclaimed.
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(syncCallsFor(failingServer)).toHaveLength(1);

    vi.setSystemTime(Date.now() + 60_000);
    await waitUntil(() => settled(failingServer));

    expect(syncCallsFor(failingServer)).toHaveLength(2);
    expect(syncCallsFor(failingServer)[1]?.[1]).toMatchObject({
      reason: 'force_sync',
      forceWrite: true,
    });
    expect(harness.log.info).toHaveBeenCalledWith(
      expect.objectContaining({ serverId: failingServer, claimed: 1 }),
      'reclaimed pending admins-cfg-sync messages',
    );
  });

  it('stops working through a batch once an entry has put the server into backoff', async () => {
    harness.sync.mockImplementation(async (serverId: string) => {
      if (serverId === batchServer && syncCallsFor(batchServer).length === 1) {
        throw new Error('bridge exploded');
      }
      return inSync;
    });
    const key = stream(batchServer);

    // One transaction, so the consumer reads the three entries as a single batch.
    await redis
      .multi()
      .xadd(key, '*', 'event', JSON.stringify({ reason: 'role_changed' }))
      .xadd(key, '*', 'event', JSON.stringify({ reason: 'role_changed' }))
      .xadd(key, '*', 'event', JSON.stringify({ reason: 'role_changed' }))
      .exec();

    await waitUntil(() => syncCallsFor(batchServer).length >= 1);
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(syncCallsFor(batchServer)).toHaveLength(1);
    expect(await pending(batchServer)).toBe(3);

    vi.setSystemTime(Date.now() + 60_000);
    await waitUntil(() => settled(batchServer));
    expect(syncCallsFor(batchServer)).toHaveLength(4);
  });

  it('leaves an unreachable delivery pending for retry and acknowledges it after the server answers', async () => {
    let answers = 0;
    harness.sync.mockImplementation(async (serverId: string) => {
      if (serverId !== unreachableServer) return inSync;
      answers += 1;
      return answers === 1 ? { ...inSync, state: 'unreachable' } : inSync;
    });
    const key = stream(unreachableServer);

    await redis.xadd(key, '*', 'event', JSON.stringify({ reason: 'role_changed' }));

    await waitUntil(() => answers === 1);
    await waitUntil(() =>
      harness.log.warn.mock.calls.some(
        ([fields, message]) =>
          message === 'admins.cfg delivery left pending for retry' &&
          (fields as { serverId: string }).serverId === unreachableServer,
      ),
    );
    expect(await pending(unreachableServer)).toBe(1);

    // An unreachable server is not hammered: the entry waits out the backoff.
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(answers).toBe(1);

    vi.setSystemTime(Date.now() + 60_000);
    await waitUntil(() => settled(unreachableServer));

    expect(answers).toBe(2);
  });
});
