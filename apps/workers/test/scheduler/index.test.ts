import type { WorkerContext, WorkerPlan, WorkerSpec } from '@squad/worker-kit';
import { runWorker } from '@squad/worker-kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createMapVoteDeps,
  createRotationProfileDeps,
  createRotationScheduleDeps,
  createScheduledTaskDeps,
  createSeasonFinalizeDeps,
  pruneScheduledTaskRuns,
} from '../../src/scheduler/deps.js';
import { runMapVoteTick } from '../../src/scheduler/map-vote-tick.js';
import { runRotationProfileTick } from '../../src/scheduler/rotation-profile-tick.js';
import { runRotationScheduleTick } from '../../src/scheduler/rotation-schedule-tick.js';
import { runScheduledTaskTick } from '../../src/scheduler/scheduled-task-tick.js';
import { runSeasonFinalizeTick } from '../../src/scheduler/season-finalize-tick.js';

/**
 * Loads the scheduler entry with the runner and every tick replaced, to assert what the worker
 * declares: one tick that fans out to the five sub-ticks, the heartbeat status, the bridge that
 * is connected eagerly and closed at cleanup. What the runner does with the plan (never two ticks
 * at once, waiting for the tick in flight at shutdown) is covered in `@squad/worker-kit`.
 */
vi.mock('@squad/worker-kit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@squad/worker-kit')>()),
  runWorker: vi.fn(),
}));

const bridge = vi.hoisted(() => ({
  connect: vi.fn(),
  close: vi.fn(),
  onLog: undefined as ((message: string, meta: object, level?: 'warn') => void) | undefined,
}));
vi.mock('@squad/bridge-client', () => ({
  BridgeClient: vi.fn(function BridgeClient(options: { onLog: typeof bridge.onLog }) {
    bridge.onLog = options.onLog;
    return { connect: bridge.connect, close: bridge.close };
  }),
}));
vi.mock('../../src/scheduler/deps.js', () => ({
  createMapVoteDeps: vi.fn(() => ({ marker: 'map-vote' })),
  createRotationProfileDeps: vi.fn(() => ({ marker: 'rotation-profile' })),
  createRotationScheduleDeps: vi.fn(() => ({ marker: 'rotation-schedule' })),
  createScheduledTaskDeps: vi.fn(() => ({ marker: 'scheduled-task' })),
  createSeasonFinalizeDeps: vi.fn(() => ({ marker: 'season-finalize' })),
  pruneScheduledTaskRuns: vi.fn(),
}));
vi.mock('../../src/scheduler/map-vote-tick.js', () => ({ runMapVoteTick: vi.fn() }));
vi.mock('../../src/scheduler/rotation-profile-tick.js', () => ({
  DEFAULT_ROTATION_PROFILE_APPLY_HOUR: 4,
  runRotationProfileTick: vi.fn(),
}));
vi.mock('../../src/scheduler/rotation-schedule-tick.js', () => ({
  runRotationScheduleTick: vi.fn(),
}));
vi.mock('../../src/scheduler/scheduled-task-tick.js', () => ({ runScheduledTaskTick: vi.fn() }));
vi.mock('../../src/scheduler/season-finalize-tick.js', () => ({ runSeasonFinalizeTick: vi.fn() }));

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), debug: vi.fn() };
const signal = new AbortController().signal;

/** Imports the entry, runs `setup` with fake resources and returns the plan it built. */
async function buildPlan(): Promise<{ plan: WorkerPlan; spec: WorkerSpec }> {
  await import('../../src/scheduler/index.js');
  const spec = vi.mocked(runWorker).mock.calls.at(-1)?.[0] as WorkerSpec;
  const ctx = { log, db: {}, redis: {}, diag: { emit: vi.fn() } } as unknown as WorkerContext;
  return { plan: spec.setup(ctx), spec };
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  bridge.connect.mockResolvedValue(undefined);
  bridge.close.mockResolvedValue(undefined);
  for (const tick of [
    runMapVoteTick,
    runRotationProfileTick,
    runRotationScheduleTick,
    runScheduledTaskTick,
    runSeasonFinalizeTick,
  ]) {
    vi.mocked(tick).mockResolvedValue({ ran: true } as never);
  }
});

describe('scheduler index', () => {
  it('declares Postgres with Drizzle and one 30 s tick', async () => {
    const { plan, spec } = await buildPlan();

    expect(spec.name).toBe('scheduler');
    expect(spec.postgres).toEqual({ drizzle: true });
    expect(plan.ticks).toHaveLength(1);
    expect(plan.ticks[0]).toMatchObject({
      intervalMs: 30_000,
      failureMessage: 'scheduler tick failed',
    });
  });

  it('runs the five sub-ticks together and logs their results', async () => {
    const { plan } = await buildPlan();

    await plan.ticks[0]?.run(signal);

    expect(runRotationScheduleTick).toHaveBeenCalledWith(
      expect.objectContaining({ marker: 'rotation-schedule' }),
    );
    expect(runRotationProfileTick).toHaveBeenCalledWith(
      expect.objectContaining({ marker: 'rotation-profile', applyHour: 4 }),
    );
    expect(runScheduledTaskTick).toHaveBeenCalledWith(
      expect.objectContaining({ marker: 'scheduled-task' }),
    );
    expect(runMapVoteTick).toHaveBeenCalledWith(expect.objectContaining({ marker: 'map-vote' }));
    expect(runSeasonFinalizeTick).toHaveBeenCalledWith(
      expect.objectContaining({ marker: 'season-finalize' }),
    );
    expect(createRotationProfileDeps).toHaveBeenCalledTimes(1);
    expect(createScheduledTaskDeps).toHaveBeenCalledTimes(1);
    expect(createRotationScheduleDeps).toHaveBeenCalledTimes(1);
    expect(createMapVoteDeps).toHaveBeenCalledTimes(1);
    expect(createSeasonFinalizeDeps).toHaveBeenCalledTimes(1);
    expect(log.info).toHaveBeenCalledWith(
      { results: expect.objectContaining({ mapVote: { ran: true } }) },
      'scheduler tick',
    );
  });

  it('logs a failing sub-tick under its own name and still completes the pass', async () => {
    const { plan } = await buildPlan();
    vi.mocked(runMapVoteTick).mockRejectedValue(new Error('vote store down'));

    await expect(plan.ticks[0]?.run(signal)).resolves.toBeUndefined();

    expect(log.error).toHaveBeenCalledWith(
      { err: 'vote store down', tick: 'mapVote' },
      'scheduler tick failed',
    );
    expect(runSeasonFinalizeTick).toHaveBeenCalled();
  });

  it('prunes the run history at most once an hour', async () => {
    const { plan } = await buildPlan();

    await plan.ticks[0]?.run(signal);
    await plan.ticks[0]?.run(signal);

    expect(pruneScheduledTaskRuns).toHaveBeenCalledTimes(1);
    expect(pruneScheduledTaskRuns).toHaveBeenCalledWith({}, expect.any(Date));
  });

  it('keeps 30 days of run history unless SCHEDULER_RUN_RETENTION_DAYS says otherwise', async () => {
    const DAY_MS = 86_400_000;
    const prunedAgeDays = async () => {
      const { plan } = await buildPlan();
      await plan.ticks[0]?.run(signal);
      const cutoff = vi.mocked(pruneScheduledTaskRuns).mock.calls.at(-1)?.[1] as Date;
      return Math.round((Date.now() - cutoff.getTime()) / DAY_MS);
    };

    expect(await prunedAgeDays()).toBe(30);

    vi.stubEnv('SCHEDULER_RUN_RETENTION_DAYS', '7');
    vi.resetModules();
    expect(await prunedAgeDays()).toBe(7);
    vi.unstubAllEnvs();
  });

  it('refuses to start on a run-history window that is not a positive whole number of days', async () => {
    vi.stubEnv('SCHEDULER_RUN_RETENTION_DAYS', '0');

    await expect(buildPlan()).rejects.toThrow(/SCHEDULER_RUN_RETENTION_DAYS must be an integer/);
    vi.unstubAllEnvs();
  });

  it('shows the time of the last tick as the heartbeat status', async () => {
    const { plan } = await buildPlan();
    const status = plan.heartbeatStatus as () => string;

    expect(status()).toBe('starting');
    await plan.ticks[0]?.run(signal);

    expect(status()).toMatch(/^running \(last tick \d{4}-\d{2}-\d{2}T/);
  });

  it('connects the bridge before the first tick without dying when it is not up', async () => {
    bridge.connect.mockRejectedValue(new Error('ENOENT'));
    const { plan } = await buildPlan();

    await expect(plan.beforeFirstTick?.()).resolves.toBeUndefined();

    expect(log.warn).toHaveBeenCalledWith({ err: 'ENOENT' }, 'bridge not reachable at startup');
  });

  it('routes bridge client logs to the worker logger at their level', async () => {
    await buildPlan();

    bridge.onLog?.('dial failed', { socket: '/x' }, 'warn');
    bridge.onLog?.('dialled', { socket: '/x' });

    expect(log.warn).toHaveBeenCalledWith({ socket: '/x' }, 'dial failed');
    expect(log.info).toHaveBeenCalledWith({ socket: '/x' }, 'dialled');
  });

  it('closes the bridge at cleanup', async () => {
    const { plan } = await buildPlan();

    await plan.cleanup?.();

    expect(bridge.close).toHaveBeenCalledTimes(1);
  });
});
