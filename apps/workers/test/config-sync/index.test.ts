import type { WorkerContext, WorkerPlan, WorkerSpec } from '@squad/worker-kit';
import { runWorker } from '@squad/worker-kit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SERVER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

const harness = vi.hoisted(() => ({
  log: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
  relayOutbox: vi.fn(),
  sync: vi.fn(),
  observeBansCfg: vi.fn(),
  bridgeClose: vi.fn(),
  bridgeConnect: vi.fn(),
  relayQuit: vi.fn(),
  streamQuit: vi.fn(),
  xreadgroup: vi.fn(),
  servers: [] as Array<{ id: string }>,
}));

vi.mock('@squad/worker-kit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@squad/worker-kit')>()),
  runWorker: vi.fn(),
}));
vi.mock('@squad/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@squad/db')>()),
  relayAdminsCfgSyncOutbox: harness.relayOutbox,
}));
vi.mock('ioredis', () => ({
  default: vi.fn(function Redis() {
    return { on: vi.fn(), quit: harness.relayQuit };
  }),
}));
vi.mock('@squad/bridge-client', () => ({
  BridgeClient: vi.fn(function BridgeClient() {
    return { connect: harness.bridgeConnect, close: harness.bridgeClose };
  }),
}));
vi.mock('../../src/config-sync/syncer.js', () => ({
  syncServerAdminsCfg: harness.sync,
  withAdminsCfgSyncLease: vi.fn(),
}));

vi.mock('../../src/config-sync/bans-cfg-observer.js', () => ({
  observeBansCfg: harness.observeBansCfg,
}));

const IN_SYNC = { state: 'in_sync', groupsCount: 0, adminsCount: 0 };

let selectCalls = 0;
let mainRedis: { xgroup: ReturnType<typeof vi.fn>; xautoclaim: ReturnType<typeof vi.fn> };

/** Imports the entry, runs `setup` with fake resources and returns the plan it built. */
async function buildPlan(): Promise<{ plan: WorkerPlan; spec: WorkerSpec }> {
  await import('../../src/config-sync/index.js');
  const spec = vi.mocked(runWorker).mock.calls.at(-1)?.[0] as WorkerSpec;
  mainRedis = {
    xgroup: vi.fn().mockResolvedValue('OK'),
    xautoclaim: vi.fn().mockResolvedValue(['0-0', [], []]),
  };
  const redis = {
    ...mainRedis,
    duplicate: vi.fn(() => ({
      on: vi.fn(),
      quit: harness.streamQuit,
      xreadgroup: harness.xreadgroup,
    })),
  };
  const db = {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(async () => {
          selectCalls += 1;
          return harness.servers;
        }),
      })),
    })),
  };
  const ctx = { log: harness.log, db, redis } as unknown as WorkerContext;
  return { plan: spec.setup(ctx), spec };
}

const signal = new AbortController().signal;

function tickNamed(plan: WorkerPlan, failureMessage: string) {
  const tick = plan.ticks.find((candidate) => candidate.failureMessage === failureMessage);
  if (!tick) throw new Error(`no tick ${failureMessage}`);
  return tick;
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  selectCalls = 0;
  harness.servers = [{ id: SERVER_ID }];
  harness.sync.mockResolvedValue(IN_SYNC);
  harness.observeBansCfg.mockResolvedValue('unchanged');
  harness.relayOutbox.mockResolvedValue({ relayed: 0 });
  harness.bridgeConnect.mockResolvedValue(undefined);
  harness.bridgeClose.mockResolvedValue(undefined);
  harness.relayQuit.mockResolvedValue('OK');
  harness.streamQuit.mockResolvedValue('OK');
  harness.xreadgroup.mockResolvedValue(null);
  process.env.REDIS_URL = 'redis://localhost:6379/15';
});

afterEach(() => {
  vi.useRealTimers();
});

describe('config-sync index.ts', () => {
  it('declares the service database and the config-sync log source', async () => {
    const { spec } = await buildPlan();

    expect(spec.name).toBe('config-sync');
    expect(spec.postgres).toEqual({ service: true });
    expect(spec.redis).toEqual({ logSource: 'config-sync' });
  });

  it('orders the startup passes server list, reclaim, relay, Bans.cfg observation and keeps the drift sweep for later', async () => {
    const { plan } = await buildPlan();

    expect(plan.ticks.map((tick) => [tick.failureMessage, tick.runAtStartup])).toEqual([
      ['server-list refresh failed', undefined],
      ['reclaim sweep failed', undefined],
      ['outbox relay sweep failed', undefined],
      ['Bans.cfg observation sweep failed', undefined],
      ['drift sweep failed', false],
    ]);
    expect(tickNamed(plan, 'reclaim sweep failed').firstRunFailure).toBe('log');
  });

  it('logs passive drift as awaiting force-sync', async () => {
    const { plan } = await buildPlan();
    await tickNamed(plan, 'server-list refresh failed').run(signal);
    harness.sync.mockResolvedValueOnce({
      state: 'drift',
      serverId: SERVER_ID,
      expectedHash: 'expected',
      actualHash: 'actual',
      groupsCount: 0,
      adminsCount: 0,
    });

    await tickNamed(plan, 'drift sweep failed').run(signal);

    expect(harness.log.warn).toHaveBeenCalledWith(
      { serverId: SERVER_ID, expected: 'expected', actual: 'actual' },
      'admins.cfg drift detected — awaiting force-sync',
    );
  });

  it('observes the Bans.cfg of every live server, and one failing server does not stop the sweep', async () => {
    const otherServerId = 'bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee';
    harness.servers = [{ id: SERVER_ID }, { id: otherServerId }];
    harness.observeBansCfg.mockRejectedValueOnce(new Error('database restarting'));
    const { plan } = await buildPlan();
    await tickNamed(plan, 'server-list refresh failed').run(signal);

    await tickNamed(plan, 'Bans.cfg observation sweep failed').run(signal);

    expect(harness.observeBansCfg.mock.calls.map(([, serverId]) => serverId)).toEqual([
      SERVER_ID,
      otherServerId,
    ]);
    expect(harness.log.error).toHaveBeenCalledWith(
      { serverId: SERVER_ID, err: 'database restarting' },
      'Bans.cfg observation failed',
    );
  });

  it('observes nothing before the server list is known', async () => {
    const { plan } = await buildPlan();

    await tickNamed(plan, 'Bans.cfg observation sweep failed').run(signal);

    expect(harness.observeBansCfg).not.toHaveBeenCalled();
  });

  it('reports the number of live servers as the heartbeat status', async () => {
    const { plan } = await buildPlan();

    expect((plan.heartbeatStatus as () => string)()).toBe('servers=0');
    await tickNamed(plan, 'server-list refresh failed').run(signal);

    expect((plan.heartbeatStatus as () => string)()).toBe('servers=1');
  });

  it('creates the consumer group of a server the first time it is listed', async () => {
    const { plan } = await buildPlan();

    await tickNamed(plan, 'server-list refresh failed').run(signal);
    await tickNamed(plan, 'server-list refresh failed').run(signal);

    expect(mainRedis.xgroup).toHaveBeenCalledTimes(1);
    expect(mainRedis.xgroup).toHaveBeenCalledWith(
      'CREATE',
      `events:admins-cfg-sync:${SERVER_ID}`,
      'config-sync',
      '0',
      'MKSTREAM',
    );
  });

  it('relays the outbox and logs how many rows went out, or why it could not', async () => {
    const { plan } = await buildPlan();
    const relay = tickNamed(plan, 'outbox relay sweep failed');

    harness.relayOutbox.mockResolvedValueOnce({ relayed: 3 });
    await relay.run(signal);
    harness.relayOutbox.mockRejectedValueOnce(new Error('redis stalled'));
    await relay.run(signal);

    expect(harness.log.info).toHaveBeenCalledWith(
      { relayed: 3 },
      'relayed admins-cfg-sync outbox rows',
    );
    expect(harness.log.warn).toHaveBeenCalledWith(
      { err: 'redis stalled' },
      'admins-cfg-sync outbox relay failed',
    );
  });

  it('refreshes the server list immediately on a NOGROUP xreadgroup error (SYNC-5)', async () => {
    // A destroyed per-server stream/group (server soft-deleted) makes the multiplexed XREADGROUP
    // reject NOGROUP for the whole batch. The worker must re-query the server list at once and
    // resume, not stall.
    vi.useFakeTimers();
    const { plan } = await buildPlan();
    await tickNamed(plan, 'server-list refresh failed').run(signal);
    const selectsBefore = selectCalls;
    harness.xreadgroup.mockRejectedValueOnce(
      new Error("NOGROUP No such key 'events:admins-cfg-sync:x' or consumer group"),
    );
    let iterations = 0;

    const loop = plan.loops?.[0]?.run({
      shouldStop: () => iterations++ >= 1,
      markProgress: () => undefined,
    });
    await vi.advanceTimersByTimeAsync(1_000);
    await loop;

    expect(selectCalls).toBeGreaterThan(selectsBefore);
  });

  it('re-creates the lost group of a still-active server and pauses instead of spinning (#873)', async () => {
    // Redis lost the group (or the whole stream) of a server that is still active: the refreshed
    // server list is unchanged, so only an explicit re-create brings the reads back.
    vi.useFakeTimers();
    const { plan } = await buildPlan();
    await tickNamed(plan, 'server-list refresh failed').run(signal);
    mainRedis.xgroup.mockClear();
    harness.xreadgroup.mockRejectedValue(
      new Error(`NOGROUP No such key 'events:admins-cfg-sync:${SERVER_ID}'`),
    );
    let iterations = 0;

    const loop = plan.loops?.[0]?.run({
      shouldStop: () => iterations++ >= 3,
      markProgress: () => undefined,
    });
    await vi.advanceTimersByTimeAsync(3_500);
    await loop;

    expect(mainRedis.xgroup).toHaveBeenCalledWith(
      'CREATE',
      `events:admins-cfg-sync:${SERVER_ID}`,
      'config-sync',
      '0',
      'MKSTREAM',
    );
    // Each failing read is followed by a one second pause.
    expect(harness.xreadgroup).toHaveBeenCalledTimes(3);
  });

  it('marks progress after every pass of the stream loop', async () => {
    vi.useFakeTimers();
    const { plan } = await buildPlan();
    const markProgress = vi.fn();
    let iterations = 0;

    const loop = plan.loops?.[0]?.run({ shouldStop: () => iterations++ >= 2, markProgress });
    // No server is listed yet, so each pass only waits out the block window.
    await vi.advanceTimersByTimeAsync(10_000);
    await loop;

    expect(markProgress).toHaveBeenCalledTimes(2);
  });

  it('stops sweeping between servers once the loop was told to stop', async () => {
    const { plan } = await buildPlan();
    await tickNamed(plan, 'server-list refresh failed').run(signal);

    await plan.loops?.[0]?.stop?.();
    await tickNamed(plan, 'drift sweep failed').run(signal);
    await tickNamed(plan, 'reclaim sweep failed').run(signal);

    expect(harness.sync).not.toHaveBeenCalled();
    expect(mainRedis.xautoclaim).not.toHaveBeenCalled();
  });

  it('closes the bridge and both extra Redis connections at cleanup, whatever fails', async () => {
    const { plan } = await buildPlan();
    harness.bridgeClose.mockRejectedValue(new Error('socket gone'));
    harness.relayQuit.mockRejectedValue(new Error('gone'));
    harness.streamQuit.mockRejectedValue(new Error('gone'));

    await expect(plan.cleanup?.()).resolves.toBeUndefined();

    expect(harness.bridgeClose).toHaveBeenCalledTimes(1);
    expect(harness.relayQuit).toHaveBeenCalledTimes(1);
    expect(harness.streamQuit).toHaveBeenCalledTimes(1);
  });

  it('starts when the bridge is not reachable yet and says so', async () => {
    harness.bridgeConnect.mockRejectedValue(new Error('ENOENT'));
    const { plan } = await buildPlan();

    await expect(plan.beforeFirstTick?.()).resolves.toBeUndefined();

    expect(harness.log.warn).toHaveBeenCalledWith(
      { err: 'ENOENT' },
      'bridge not reachable at startup',
    );
  });
});
