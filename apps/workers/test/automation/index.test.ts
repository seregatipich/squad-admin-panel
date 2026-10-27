import { DEFAULT_ITERATION_ALLOWANCE_MS } from '@squad/shared-config';
import type { WorkerContext, WorkerPlan, WorkerSpec } from '@squad/worker-kit';
import { runWorker } from '@squad/worker-kit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runDispatchLoop } from '../../src/automation/dispatch.js';
import { loadEnabledAutomationRules } from '../../src/automation/rules/deps.js';
import { processAutomationEnvelope } from '../../src/automation/rules/runtime.js';

/**
 * Loads the automation entry with the runner and the rule engine replaced, to assert what the
 * worker declares: one dispatch loop that feeds the heartbeat gate, envelopes that reach the rule
 * engine, and a rule snapshot that is reused briefly instead of read for every event. What the
 * runner does with the plan is covered in `@squad/worker-kit`.
 */
vi.mock('@squad/worker-kit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@squad/worker-kit')>()),
  runWorker: vi.fn(),
}));
vi.mock('../../src/automation/dispatch.js', () => ({ runDispatchLoop: vi.fn() }));
vi.mock('../../src/automation/rules/deps.js', () => ({
  automationRconRequestId: vi.fn(),
  createRunMatchDeps: vi.fn(),
  loadEnabledAutomationRules: vi.fn(),
  resolvePlayerFlags: vi.fn(),
}));
vi.mock('../../src/automation/rules/runtime.js', () => ({
  processAutomationEnvelope: vi.fn(),
}));

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), debug: vi.fn() };

/** Imports the entry, runs `setup` with fake resources and returns the plan it built. */
async function buildPlan(): Promise<{
  plan: WorkerPlan;
  spec: WorkerSpec;
  redis: { marker: string; duplicate: ReturnType<typeof vi.fn> };
  consumerRedis: { marker: string; on: ReturnType<typeof vi.fn>; quit: ReturnType<typeof vi.fn> };
}> {
  await import('../../src/automation/index.js');
  const spec = vi.mocked(runWorker).mock.calls.at(-1)?.[0] as WorkerSpec;
  const consumerRedis = { marker: 'consumer', on: vi.fn(), quit: vi.fn().mockResolvedValue('OK') };
  const redis = { marker: 'redis', duplicate: vi.fn(() => consumerRedis) };
  const ctx = { log, db: {}, redis } as unknown as WorkerContext;
  return { plan: spec.setup(ctx), spec, redis, consumerRedis };
}

/** Starts the dispatch loop and returns the options it was started with. */
function startLoop(plan: WorkerPlan) {
  const markProgress = vi.fn();
  const shouldStop = vi.fn(() => false);
  plan.loops?.[0]?.run({ shouldStop, markProgress });
  const opts = vi.mocked(runDispatchLoop).mock.calls.at(-1)?.[0];
  if (!opts) throw new Error('dispatch loop did not start');
  return { opts, markProgress, shouldStop };
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.mocked(loadEnabledAutomationRules).mockResolvedValue([]);
  vi.mocked(processAutomationEnvelope).mockResolvedValue({} as never);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('automation index', () => {
  it('declares the service database, a Redis timeout above the consumer block and no lifecycle events', async () => {
    const { spec } = await buildPlan();

    expect(spec.name).toBe('automation');
    expect(spec.postgres).toEqual({ service: true });
    expect(spec.redis).toEqual({ commandTimeoutMs: 15_000 });
    expect(spec.lifecycleDiag).toBe(false);
  });

  it('runs one dispatch loop wired to the runner stop flag and heartbeat progress mark', async () => {
    const { plan } = await buildPlan();

    const { opts, markProgress, shouldStop } = startLoop(plan);

    expect(plan.ticks).toEqual([]);
    expect(plan.loops).toHaveLength(1);
    expect(plan.loops?.[0]?.staleAfterMs).toBe(DEFAULT_ITERATION_ALLOWANCE_MS);
    expect(opts.shouldStop).toBe(shouldStop);
    expect(opts.onIteration).toBe(markProgress);
  });

  it('reads the stream on a connection of its own and closes it at shutdown', async () => {
    const { plan, redis, consumerRedis } = await buildPlan();

    const { opts } = startLoop(plan);

    expect(opts.redis).toBe(consumerRedis);
    expect(opts.redis).not.toBe(redis);
    expect(consumerRedis.quit).not.toHaveBeenCalled();
    await plan.cleanup?.();
    expect(consumerRedis.quit).toHaveBeenCalledTimes(1);
  });

  it('hands each envelope to the rule engine', async () => {
    const { plan } = await buildPlan();
    const { opts } = startLoop(plan);
    const envelope = { event_id: 'evt-1', type: 'player.connected' } as never;

    await expect(opts.onEnvelope(envelope)).resolves.toBeUndefined();

    expect(processAutomationEnvelope).toHaveBeenCalledWith(
      expect.objectContaining({ redis: expect.objectContaining({ marker: 'redis' }) }),
      envelope,
    );
  });

  it('reuses the enabled-rules snapshot for 15 s and reloads it afterwards', async () => {
    vi.useFakeTimers();
    const { plan } = await buildPlan();
    const { opts } = startLoop(plan);
    const envelope = { event_id: 'evt-1', type: 'player.connected' } as never;
    await opts.onEnvelope(envelope);
    const deps = vi.mocked(processAutomationEnvelope).mock.calls[0]?.[0];

    await deps?.loadRules();
    await deps?.loadRules();
    expect(loadEnabledAutomationRules).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() + 16_000);
    await deps?.loadRules();
    expect(loadEnabledAutomationRules).toHaveBeenCalledTimes(2);
  });
});
