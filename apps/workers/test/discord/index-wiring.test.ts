import type { WorkerContext, WorkerSpec } from '@squad/worker-kit';
import { runWorker } from '@squad/worker-kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runNotifyLoop } from '../../src/discord/consume.js';
import { runRoleSyncLoop } from '../../src/discord/role-sync-consume.js';
import { runStatusChannelLoop } from '../../src/discord/status-channel-loop.js';

/**
 * Loads `src/index.ts` with the runner and every loop mocked, so the wiring the worker declares
 * can be asserted: which Redis connection each loop gets (#1294), whether shutdown can interrupt
 * a sleeping loop (#893) and which loops gate the heartbeat. What the runner does with a plan (a
 * dying loop ends the process, a stale loop stops the heartbeat) is covered in `@squad/worker-kit`.
 */

vi.mock('@squad/worker-kit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@squad/worker-kit')>()),
  runWorker: vi.fn(),
}));
vi.mock('../../src/discord/consume.js', () => ({ runNotifyLoop: vi.fn() }));
vi.mock('../../src/discord/role-sync-consume.js', () => ({ runRoleSyncLoop: vi.fn() }));
vi.mock('../../src/discord/status-channel-loop.js', () => ({
  DEFAULT_STATUS_CHANNEL_TICK_MS: 600_000,
  runStatusChannelLoop: vi.fn(),
}));

interface FakeRedis {
  label: string;
  on: ReturnType<typeof vi.fn>;
  quit: ReturnType<typeof vi.fn>;
  duplicate: ReturnType<typeof vi.fn>;
}

let duplicates: FakeRedis[];

function makeFakeRedis(label: string): FakeRedis {
  return {
    label,
    on: vi.fn(),
    quit: vi.fn().mockResolvedValue('OK'),
    duplicate: vi.fn(() => {
      const copy = makeFakeRedis(`${label}:dup${duplicates.length}`);
      duplicates.push(copy);
      return copy;
    }),
  };
}

/** Imports the worker entry and returns the spec it handed to `runWorker`. */
async function loadSpec(): Promise<WorkerSpec> {
  await import('../../src/discord/index.js');
  return vi.mocked(runWorker).mock.calls.at(-1)?.[0] as WorkerSpec;
}

function context(redis: FakeRedis | null) {
  return { db: {}, redis, log: {} } as unknown as WorkerContext;
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  duplicates = [];
  process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  process.env.LOG_LEVEL = 'silent';
});

describe('discord index wiring', () => {
  it('runs without Postgres or Redis when they are unset and declares no lifecycle events', async () => {
    const spec = await loadSpec();

    expect(spec.name).toBe('discord');
    expect(spec.postgres).toMatchObject({ optional: true });
    expect(spec.redis).toMatchObject({ optional: true });
    expect(spec.lifecycleDiag).toBe(false);
  });

  it('gives each blocking XREADGROUP loop its own Redis connection (#1294)', async () => {
    const spec = await loadSpec();
    const main = makeFakeRedis('main');
    const plan = spec.setup(context(main));
    for (const loop of plan.loops ?? []) {
      loop.run({ shouldStop: () => false, markProgress: () => undefined });
    }

    const notifyRedis = vi.mocked(runNotifyLoop).mock.calls.at(-1)?.[0].redis;
    const roleSyncRedis = vi.mocked(runRoleSyncLoop).mock.calls.at(-1)?.[0].redis;
    const statusRedis = vi.mocked(runStatusChannelLoop).mock.calls.at(-1)?.[0].redis;
    expect(notifyRedis).toBeDefined();
    expect(roleSyncRedis).toBeDefined();
    expect(notifyRedis).not.toBe(roleSyncRedis);
    expect(notifyRedis).not.toBe(main);
    expect(roleSyncRedis).not.toBe(main);
    expect(statusRedis).toBe(main);
  });

  it('gates the heartbeat on the two consumer loops and not on the ten-minute status loop', async () => {
    const spec = await loadSpec();
    const plan = spec.setup(context(makeFakeRedis('main')));

    expect(plan.loops?.map(({ name, staleAfterMs }) => [name, staleAfterMs !== undefined])).toEqual(
      [
        ['notify', true],
        ['role-sync', true],
        ['status-channel', false],
      ],
    );
  });

  it('hands each loop the runner stop flag and progress mark', async () => {
    const spec = await loadSpec();
    const plan = spec.setup(context(makeFakeRedis('main')));
    const shouldStop = vi.fn(() => false);
    const markProgress = vi.fn();
    for (const loop of plan.loops ?? []) loop.run({ shouldStop, markProgress });

    expect(vi.mocked(runNotifyLoop).mock.calls.at(-1)?.[0].onIteration).toBe(markProgress);
    expect(vi.mocked(runRoleSyncLoop).mock.calls.at(-1)?.[0].onIteration).toBe(markProgress);
    expect(vi.mocked(runStatusChannelLoop).mock.calls.at(-1)?.[0].shouldStop).toBe(shouldStop);
  });

  it('lets shutdown interrupt a sleeping loop instead of waiting out a retry delay (#893)', async () => {
    const spec = await loadSpec();
    const plan = spec.setup(context(makeFakeRedis('main')));
    const notify = plan.loops?.[0];
    notify?.run({ shouldStop: () => false, markProgress: () => undefined });

    const notifySleep = vi.mocked(runNotifyLoop).mock.calls.at(-1)?.[0].sleep;
    const pending = notifySleep?.(3_600_000);
    await notify?.stop?.();

    await expect(pending).resolves.toBeUndefined();
  });

  it('reports the delivery counters as the heartbeat status', async () => {
    const spec = await loadSpec();
    const plan = spec.setup(context(makeFakeRedis('main')));
    plan.loops?.[0]?.run({ shouldStop: () => false, markProgress: () => undefined });

    const onDelivery = vi.mocked(runNotifyLoop).mock.calls.at(-1)?.[0].onDelivery;
    onDelivery?.({ sent: 2, failed: 1, unconfirmed: 0, rateLimited: 3 });
    const status = (spec.heartbeatStatus as () => string)();

    expect(status).toBe('sent=2 failed=1 rateLimited=3');
  });

  it('closes the loop connections once the loops have ended', async () => {
    const spec = await loadSpec();
    const plan = spec.setup(context(makeFakeRedis('main')));
    for (const loop of plan.loops ?? []) {
      loop.run({ shouldStop: () => false, markProgress: () => undefined });
    }
    duplicates[0]?.quit.mockRejectedValueOnce(new Error('already closed'));

    await plan.cleanup?.();

    expect(duplicates).toHaveLength(2);
    for (const connection of duplicates) expect(connection.quit).toHaveBeenCalled();
  });

  it('stays idle without loops when the database or the encryption key is missing', async () => {
    const spec = await loadSpec();

    expect(spec.setup(context(null)).loops).toBeUndefined();
    delete process.env.APP_ENCRYPTION_KEY;
    expect(spec.setup(context(makeFakeRedis('main'))).loops).toBeUndefined();
  });

  it('exits the process when the encryption key is not valid base64 of 32 bytes', async () => {
    const spec = await loadSpec();
    process.env.APP_ENCRYPTION_KEY = 'too-short';
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('exit');
    }) as never);

    expect(() => spec.setup(context(makeFakeRedis('main')))).toThrow('exit');

    expect(exit).toHaveBeenCalledWith(1);
    exit.mockRestore();
  });
});
