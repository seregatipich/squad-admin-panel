import type { WorkerContext, WorkerPlan, WorkerSpec } from '@squad/worker-kit';
import { runWorker } from '@squad/worker-kit';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { encrypt, serialize } from '../../../api/src/lib/crypto.js';

/**
 * Loads the rcon worker entry with the runner, the live-server query and the supervisor replaced,
 * to prove what the worker declares: the reconcile pass decrypts the credentials blobs written by
 * the API, hints reach the supervisor, the heartbeat follows the supervisor's polling and the
 * cleanup stops everything it opened. What the runner does with the plan (signals, heartbeat,
 * watchdog) is covered in `@squad/worker-kit`.
 */
const harness = vi.hoisted(() => {
  const supervisors: Array<{
    reconcile: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
    hint: ReturnType<typeof vi.fn>;
    isPolling: ReturnType<typeof vi.fn>;
    size: ReturnType<typeof vi.fn>;
    stalledServers: ReturnType<typeof vi.fn>;
    setPause: ReturnType<typeof vi.fn>;
  }> = [];
  const log = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn(), fatal: vi.fn() };
  return { supervisors, log, rows: [] as unknown[], pauses: new Map<string, string>() };
});

vi.mock('@squad/worker-kit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@squad/worker-kit')>()),
  runWorker: vi.fn(),
}));
vi.mock('@squad/shared-config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@squad/shared-config')>()),
  resolveRconHost: vi.fn((host: string) => host),
}));
vi.mock('../../src/rcon/live-servers.js', () => ({
  listLiveRconServers: vi.fn(async () => harness.rows),
}));
vi.mock('../../src/rcon/supervisor.js', () => ({
  RconSupervisor: vi.fn(function RconSupervisor() {
    const instance = {
      reconcile: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      hint: vi.fn(),
      setPause: vi.fn(),
      isPolling: vi.fn(() => true),
      size: vi.fn(() => 2),
      stalledServers: vi.fn(() => 1),
    };
    harness.supervisors.push(instance);
    return instance;
  }),
}));

const KEY = Buffer.alloc(32, 7);

function credentialRow(serverId: string, blob: Buffer) {
  return {
    serverId,
    runtime: 'managed',
    host: '10.0.0.5',
    port: 21114,
    queryPort: 27165,
    tickrate: null,
    seedLiveAt: null,
    seedHysteresis: null,
    blob,
  };
}

let exitSpy: MockInstance<typeof process.exit>;
let hints: {
  on: ReturnType<typeof vi.fn>;
  subscribe: ReturnType<typeof vi.fn>;
  quit: ReturnType<typeof vi.fn>;
};

/** Imports the entry, runs `setup` with fake resources and returns the plan it built. */
async function buildPlan(): Promise<{ plan: WorkerPlan; spec: WorkerSpec }> {
  await import('../../src/rcon/index.js');
  const spec = vi.mocked(runWorker).mock.calls.at(-1)?.[0] as WorkerSpec;
  const ctx = {
    log: harness.log,
    db: {},
    diag: { emit: vi.fn() },
    redis: {
      duplicate: vi.fn(() => hints),
      mget: vi.fn(async (keys: string[]) => keys.map((key) => harness.pauses.get(key) ?? null)),
    },
  } as unknown as WorkerContext;
  return { plan: spec.setup(ctx), spec };
}

/** Runs the reconcile pass and returns the targets the supervisor was given. */
async function reconcileTargets(plan: WorkerPlan) {
  await plan.ticks[0]?.run(new AbortController().signal);
  const supervisor = harness.supervisors.at(-1);
  if (!supervisor) throw new Error('supervisor was not constructed');
  return {
    supervisor,
    targets: supervisor.reconcile.mock.calls[0]?.[0] as Array<{
      serverId: string;
      password: string;
      host: string;
    }>,
  };
}

describe('rcon worker entry', () => {
  beforeEach(() => {
    vi.resetModules();
    harness.supervisors.length = 0;
    harness.rows = [];
    harness.pauses.clear();
    vi.clearAllMocks();
    hints = {
      on: vi.fn(),
      subscribe: vi.fn().mockResolvedValue(1),
      quit: vi.fn().mockResolvedValue('OK'),
    };
    process.env.APP_ENCRYPTION_KEY = KEY.toString('base64');
    delete process.env.EXTERNAL_HOST_PRIVATE_ALLOWLIST;
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
  });

  afterEach(() => {
    exitSpy.mockRestore();
  });

  it('declares the service database, the Redis log source and a three second shutdown watchdog', async () => {
    const { spec } = await buildPlan();

    expect(spec.name).toBe('rcon');
    expect(spec.postgres).toEqual({ service: true });
    expect(spec.redis).toMatchObject({ logSource: 'rcon', commandTimeoutMs: 15_000 });
    expect(spec.shutdownWatchdogMs).toBe(3_000);
  });

  it('decrypts the blob the API stored into the supervisor target password', async () => {
    harness.rows = [
      credentialRow('srv-a', serialize(encrypt(KEY, 'пароль-rcon'))),
      credentialRow('srv-b', serialize(encrypt(KEY, 'second-password'))),
    ];
    const { plan } = await buildPlan();

    const { targets } = await reconcileTargets(plan);

    expect(targets.map((t) => [t.serverId, t.password])).toEqual([
      ['srv-a', 'пароль-rcon'],
      ['srv-b', 'second-password'],
    ]);
    expect(harness.log.error).not.toHaveBeenCalled();
  });

  it('skips a server whose blob cannot be decrypted, logs it without the secret, and keeps the rest', async () => {
    const wrongKey = Buffer.alloc(32, 9);
    const wrongIv = encrypt(KEY, 'wrong-iv-secret');
    wrongIv.iv = Buffer.alloc(16, 1).toString('base64');
    const wrongTag = encrypt(KEY, 'wrong-tag-secret');
    wrongTag.tag = Buffer.alloc(8, 1).toString('base64');
    harness.rows = [
      credentialRow('bad-key', serialize(encrypt(wrongKey, 'other-key-secret'))),
      credentialRow('bad-iv', serialize(wrongIv)),
      credentialRow('bad-tag', serialize(wrongTag)),
      credentialRow('not-json', Buffer.from('this is not json')),
      credentialRow('bad-shape', Buffer.from(JSON.stringify({ v: 2, kv: 1 }))),
      credentialRow('good', serialize(encrypt(KEY, 'good-password'))),
    ];
    const { plan } = await buildPlan();

    const { targets } = await reconcileTargets(plan);

    expect(targets.map((t) => [t.serverId, t.password])).toEqual([['good', 'good-password']]);

    const failedServers = harness.log.error.mock.calls
      .filter(([, message]) => message === 'rcon credentials decrypt failed')
      .map(([fields]) => (fields as { serverId: string }).serverId);
    expect(failedServers).toEqual(['bad-key', 'bad-iv', 'bad-tag', 'not-json', 'bad-shape']);

    const logged = JSON.stringify(harness.log.error.mock.calls);
    for (const secret of [
      'other-key-secret',
      'wrong-iv-secret',
      'wrong-tag-secret',
      'good-password',
    ]) {
      expect(logged).not.toContain(secret);
    }
  });

  it('refuses to start when APP_ENCRYPTION_KEY does not decode to 32 bytes', async () => {
    process.env.APP_ENCRYPTION_KEY = Buffer.alloc(16, 7).toString('base64');

    await buildPlan().catch(() => undefined);

    expect(harness.log.fatal).toHaveBeenCalledWith('APP_ENCRYPTION_KEY must decode to 32 bytes');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('refuses to start when the private host allowlist is invalid', async () => {
    process.env.EXTERNAL_HOST_PRIVATE_ALLOWLIST = 'not-a-cidr';

    await buildPlan().catch(() => undefined);

    expect(harness.log.fatal).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(String) }),
      'EXTERNAL_HOST_PRIVATE_ALLOWLIST is invalid',
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('forwards a refresh hint from the subscribed channel and ignores other channels', async () => {
    const { plan } = await buildPlan();
    await plan.beforeFirstTick?.();
    const onMessage = hints.on.mock.calls.find(([event]) => event === 'message')?.[1] as (
      channel: string,
      raw: string,
    ) => void;
    const hint = JSON.stringify({
      server_id: 'srv-a',
      scopes: ['roster'],
      reason: 'player.joined',
    });

    onMessage('some:other:channel', hint);
    onMessage('rcon:refresh', 'not json');
    onMessage('rcon:refresh', hint);

    expect(hints.subscribe).toHaveBeenCalledWith('rcon:refresh');
    const supervisor = harness.supervisors.at(-1);
    expect(supervisor?.hint).toHaveBeenCalledTimes(1);
    expect(supervisor?.hint).toHaveBeenCalledWith('srv-a', ['roster'], 'player.joined');
  });

  it('hands the pause stored for a server to its target (#194)', async () => {
    const until = Date.now() + 60_000;
    harness.pauses.set(
      'rcon:pause:srv-a',
      JSON.stringify({
        until,
        set_at: Date.now(),
        by_player_id: 'p1',
        by_name: 'Operator',
        reason: null,
      }),
    );
    harness.rows = [
      credentialRow('srv-a', serialize(encrypt(KEY, 'one'))),
      credentialRow('srv-b', serialize(encrypt(KEY, 'two'))),
    ];
    const { plan } = await buildPlan();

    const { targets } = await reconcileTargets(plan);

    expect(targets.find((t) => t.serverId === 'srv-a')).toMatchObject({ pause: { until } });
    expect(targets.find((t) => t.serverId === 'srv-b')).toMatchObject({ pause: null });
  });

  it('applies a pause announced on the pause channel from the stored key, not from the message', async () => {
    harness.pauses.set(
      'rcon:pause:srv-a',
      JSON.stringify({
        until: Date.now() + 60_000,
        set_at: Date.now(),
        by_player_id: null,
        by_name: null,
        reason: null,
      }),
    );
    const { plan } = await buildPlan();
    await plan.beforeFirstTick?.();
    const onMessage = hints.on.mock.calls.find(([event]) => event === 'message')?.[1] as (
      channel: string,
      raw: string,
    ) => void;
    const supervisor = harness.supervisors.at(-1);

    onMessage('rcon:pause:changed', 'srv-a');
    onMessage('rcon:pause:changed', 'srv-b');

    expect(hints.subscribe).toHaveBeenCalledWith('rcon:pause:changed');
    await vi.waitFor(() => expect(supervisor?.setPause).toHaveBeenCalledTimes(2));
    expect(supervisor?.setPause).toHaveBeenCalledWith(
      'srv-a',
      expect.objectContaining({ by_player_id: null }),
    );
    expect(supervisor?.setPause).toHaveBeenCalledWith('srv-b', null);
  });

  it('carries on without hints when the subscription fails', async () => {
    hints.subscribe.mockRejectedValue(new Error('LOADING'));
    const { plan } = await buildPlan();

    await expect(plan.beforeFirstTick?.()).resolves.toBeUndefined();

    expect(harness.log.warn).toHaveBeenCalledWith(
      { err: 'LOADING' },
      'rcon refresh hint subscribe failed',
    );
  });

  it('reports the supervisor in the heartbeat status and withholds the beat while no server polls', async () => {
    const { plan } = await buildPlan();
    const supervisor = harness.supervisors.at(-1);

    expect((plan.heartbeatStatus as () => string)()).toBe('targets=2 stalled=1');
    expect(plan.healthy?.()).toBe(true);
    supervisor?.isPolling.mockReturnValue(false);
    expect(plan.healthy?.()).toBe(false);
  });

  it('stops the supervisor and the hint connection at cleanup, even when they fail to stop', async () => {
    const { plan } = await buildPlan();
    const supervisor = harness.supervisors.at(-1);
    supervisor?.stop.mockRejectedValue(new Error('supervisor stuck'));
    hints.quit.mockRejectedValue(new Error('gone'));

    await expect(plan.cleanup?.()).resolves.toBeUndefined();

    expect(supervisor?.stop).toHaveBeenCalledTimes(1);
    expect(hints.quit).toHaveBeenCalledTimes(1);
  });
});
