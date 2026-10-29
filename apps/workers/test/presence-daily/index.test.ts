import type { WorkerContext, WorkerPlan, WorkerSpec } from '@squad/worker-kit';
import { runWorker } from '@squad/worker-kit';
import { expect, it, vi } from 'vitest';

/**
 * Loads the presence-daily entry with the runner replaced, to assert how the hourly tick is
 * declared (D-026): a slow co-play pass must neither start a second pass beside it nor kill the
 * worker on its first run.
 */
vi.mock('@squad/worker-kit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@squad/worker-kit')>()),
  runWorker: vi.fn(),
}));

it('declares the hourly tick as skip-on-overlap and non-fatal on the first run', async () => {
  await import('../../src/presence-daily/index.js');
  const spec = vi.mocked(runWorker).mock.calls.at(-1)?.[0] as WorkerSpec;
  const ctx = { sql: {}, diag: { emit: vi.fn() } } as unknown as WorkerContext;

  const plan: WorkerPlan = spec.setup(ctx);

  expect(plan.ticks).toHaveLength(1);
  expect(plan.ticks?.[0]).toMatchObject({ overlap: 'skip', firstRunFailure: 'log' });
});
