import type { WorkerContext, WorkerPlan, WorkerSpec } from '@squad/worker-kit';
import { runWorker } from '@squad/worker-kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createRedisMemoryWatch } from '../../src/metrics-sampler/redis-memory.js';
import { createSampler } from '../../src/metrics-sampler/sampler.js';

/**
 * Loads the metrics-sampler entry with the runner replaced, to assert what the worker declares:
 * the 15 s sampling pass with the Redis memory watch wired in, a bridge that is closed at cleanup
 * and a short shutdown watchdog. What the runner does with the plan is covered in
 * `@squad/worker-kit`; the real process is `contract.test.ts`.
 */
vi.mock('@squad/worker-kit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@squad/worker-kit')>()),
  runWorker: vi.fn(),
}));

const bridge = vi.hoisted(() => ({
  close: vi.fn(),
  onLog: undefined as ((message: string, meta: object) => void) | undefined,
}));
vi.mock('@squad/bridge-client', () => ({
  BridgeClient: vi.fn(function BridgeClient(options: { onLog: typeof bridge.onLog }) {
    bridge.onLog = options.onLog;
    return { close: bridge.close };
  }),
}));
vi.mock('../../src/metrics-sampler/sampler.js', () => ({
  createSampler: vi.fn(() => vi.fn(async () => undefined)),
}));
vi.mock('../../src/metrics-sampler/redis-memory.js', () => ({
  createRedisMemoryWatch: vi.fn(() => vi.fn(async () => undefined)),
}));

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), debug: vi.fn() };
const redis = { marker: 'redis' };
const diag = { emit: vi.fn() };

/** Imports the entry, runs `setup` with fake resources and returns the plan it built. */
async function buildPlan(): Promise<{ plan: WorkerPlan; spec: WorkerSpec }> {
  await import('../../src/metrics-sampler/index.js');
  const spec = vi.mocked(runWorker).mock.calls.at(-1)?.[0] as WorkerSpec;
  return { plan: spec.setup({ log, redis, diag } as unknown as WorkerContext), spec };
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  bridge.close.mockResolvedValue(undefined);
});

describe('metrics-sampler index', () => {
  it('copies its logs into the panel log stream and bounds a stalled shutdown', async () => {
    const { spec } = await buildPlan();

    expect(spec.name).toBe('metrics-sampler');
    expect(spec.redis).toEqual({ logSource: 'worker' });
    expect(spec.shutdownWatchdogMs).toBe(3_000);
  });

  it('samples every 15 s with the Redis memory watch wired in, and starts even when the first pass hangs', async () => {
    const { plan } = await buildPlan();

    expect(plan.ticks).toHaveLength(1);
    expect(plan.ticks[0]).toMatchObject({ intervalMs: 15_000, firstRunFailure: 'log' });
    expect(createRedisMemoryWatch).toHaveBeenCalledWith({ redis, diag, log });
    expect(createSampler).toHaveBeenCalledWith(
      expect.objectContaining({ redis, log, checkRedisMemory: expect.any(Function) }),
    );
  });

  it('logs bridge client messages at debug level under the bridge source', async () => {
    await buildPlan();

    bridge.onLog?.('dialled', { socket: '/x' });

    expect(log.debug).toHaveBeenCalledWith({ src: 'bridge', socket: '/x' }, 'dialled');
  });

  it('closes the bridge at cleanup even when that fails', async () => {
    const { plan } = await buildPlan();
    bridge.close.mockRejectedValue(new Error('socket gone'));

    await expect(plan.cleanup?.()).resolves.toBeUndefined();

    expect(bridge.close).toHaveBeenCalledTimes(1);
  });
});
