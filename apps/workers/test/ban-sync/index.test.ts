import type { WorkerContext, WorkerPlan, WorkerSpec } from '@squad/worker-kit';
import { runWorker } from '@squad/worker-kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runManualQueueLoop } from '../../src/ban-sync/manual-queue.js';
import { createSyncSourceDeps, syncSource } from '../../src/ban-sync/sync-source.js';
import { createTickDeps, runBanSyncTick } from '../../src/ban-sync/tick.js';

/**
 * Loads the ban-sync entry with the runner and its collaborators replaced, to assert what the
 * worker declares: the tick and its overlap policy, the manual-queue loop with its own
 * connection, and that shutdown ends both promptly. What the runner does with the plan is
 * covered in `@squad/worker-kit`; the real shutdown is `shutdown.regression.test.ts`.
 */
vi.mock('@squad/worker-kit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@squad/worker-kit')>()),
  runWorker: vi.fn(),
}));
vi.mock('../../src/ban-sync/manual-queue.js', () => ({ runManualQueueLoop: vi.fn() }));
vi.mock('../../src/ban-sync/sync-source.js', () => ({
  createSyncSourceDeps: vi.fn(() => ({ marker: 'sync-deps' })),
  syncSource: vi.fn(),
}));
vi.mock('../../src/ban-sync/tick.js', () => ({
  createTickDeps: vi.fn(() => ({ marker: 'tick-deps' })),
  runBanSyncTick: vi.fn(),
}));

const SOURCE_ROW = {
  id: 'source-1',
  name: 'RuBans',
  url: 'https://example.com/bans.cfg',
  format: 'squad_bans_cfg',
  authHeaderEncrypted: null,
  parserConfig: {},
  consecutiveFailures: 0,
  lastSyncAt: null,
  pollIntervalMinutes: 15,
};

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), debug: vi.fn() };
let manualRedis: { on: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> };
let rows: unknown[];

/** Imports the entry, runs `setup` with fake resources and returns the plan it built. */
async function buildPlan(): Promise<{ plan: WorkerPlan; spec: WorkerSpec }> {
  await import('../../src/ban-sync/index.js');
  const spec = vi.mocked(runWorker).mock.calls.at(-1)?.[0] as WorkerSpec;
  const db = {
    select: vi.fn(() => ({
      from: vi.fn(() => ({ where: vi.fn(() => ({ limit: vi.fn(async () => rows) })) })),
    })),
  };
  const redis = { duplicate: vi.fn(() => manualRedis) };
  const ctx = { log, db, redis, diag: { emit: vi.fn() } } as unknown as WorkerContext;
  return { plan: spec.setup(ctx), spec };
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  manualRedis = { on: vi.fn(), disconnect: vi.fn() };
  rows = [SOURCE_ROW];
  process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  vi.mocked(runBanSyncTick).mockResolvedValue({
    due: 0,
    synced: 0,
    failed: 0,
    skipped: 0,
  } as never);
});

describe('ban-sync index', () => {
  it('declares Postgres with Drizzle and a Redis timeout above the manual-queue block', async () => {
    const { spec } = await buildPlan();

    expect(spec.name).toBe('ban-sync');
    expect(spec.postgres).toEqual({ drizzle: true });
    expect(spec.redis).toEqual({ commandTimeoutMs: 15_000 });
  });

  it('runs the sync tick, logs its result and never lets a failure out of the pass', async () => {
    const { plan } = await buildPlan();
    const tick = plan.ticks[0];
    expect(tick?.intervalMs).toBe(60_000);
    expect(tick?.overlap).toEqual({
      warn: 'previous ban-sync tick still running; this tick skipped',
    });

    await tick?.run(new AbortController().signal);
    vi.mocked(runBanSyncTick).mockRejectedValueOnce(new Error('database down'));
    await expect(tick?.run(new AbortController().signal)).resolves.toBeUndefined();

    expect(log.info).toHaveBeenCalledWith(expect.anything(), 'ban-sync tick');
    expect(log.error).toHaveBeenCalledWith({ err: 'database down' }, 'ban-sync tick failed');
  });

  it('feeds the manual-queue loop its own connection and the heartbeat progress mark', async () => {
    const { plan } = await buildPlan();
    const loop = plan.loops?.[0];
    const shouldStop = vi.fn(() => false);
    const markProgress = vi.fn();

    loop?.run({ shouldStop, markProgress });

    const deps = vi.mocked(runManualQueueLoop).mock.calls[0]?.[0];
    expect(loop?.name).toBe('manual-queue');
    expect(loop?.staleAfterMs).toBeGreaterThan(5_000);
    expect(deps?.redis).toBe(manualRedis);
    expect(deps?.shouldStop).toBe(shouldStop);
    expect(deps?.onIteration).toBe(markProgress);
    expect(createSyncSourceDeps).toHaveBeenCalledTimes(1);
  });

  it('loads a source by id for a manual job and syncs it through the shared dependencies', async () => {
    const { plan } = await buildPlan();
    plan.loops?.[0]?.run({ shouldStop: () => false, markProgress: () => undefined });
    const deps = vi.mocked(runManualQueueLoop).mock.calls[0]?.[0];

    await expect(deps?.loadSource('source-1')).resolves.toEqual({
      ...SOURCE_ROW,
      lastSyncAt: null,
    });
    rows = [];
    await expect(deps?.loadSource('gone')).resolves.toBeNull();
    await deps?.syncOne({ id: 'source-1' } as never);

    expect(syncSource).toHaveBeenCalledWith({ marker: 'sync-deps' }, { id: 'source-1' });
  });

  it('clears the backoff of a source after a manual sync that succeeded', async () => {
    const { plan } = await buildPlan();
    plan.loops?.[0]?.run({ shouldStop: () => false, markProgress: () => undefined });
    const backoff = vi.mocked(createTickDeps).mock.calls[0]?.[2] as Map<string, unknown>;
    backoff.set('source-1', { failures: 3 });
    backoff.set('source-2', { failures: 1 });
    const deps = vi.mocked(runManualQueueLoop).mock.calls[0]?.[0];

    deps?.onSynced?.({ id: 'source-1' } as never, { ok: false } as never);
    expect(backoff.has('source-1')).toBe(true);
    deps?.onSynced?.({ id: 'source-1' } as never, { ok: true } as never);

    expect(backoff.has('source-1')).toBe(false);
    expect(backoff.has('source-2')).toBe(true);
  });

  it('ends the blocked read by closing its connection and tells the tick to stop between sources', async () => {
    const { plan } = await buildPlan();
    const stopped = vi.mocked(createTickDeps).mock.calls[0]?.[4] as () => boolean;
    expect(stopped()).toBe(false);

    await plan.loops?.[0]?.stop?.();

    expect(manualRedis.disconnect).toHaveBeenCalledTimes(1);
    expect(stopped()).toBe(true);
  });

  it('logs errors of the manual-queue connection and keeps going', async () => {
    await buildPlan();

    const onError = manualRedis.on.mock.calls.find(([event]) => event === 'error')?.[1] as (
      err: Error,
    ) => void;
    onError(new Error('connection reset'));

    expect(log.warn).toHaveBeenCalledWith(
      { err: 'connection reset' },
      'manual-queue redis error (will retry)',
    );
  });
});
