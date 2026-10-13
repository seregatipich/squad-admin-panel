import { TickTimeoutError } from '@squad/worker-kit';
import { describe, expect, it, vi } from 'vitest';
import { createSubTickRunner, SUB_TICK_TIMEOUT_MS } from '../../src/scheduler/sub-ticks.js';

function reporter() {
  return { failed: vi.fn(), skipped: vi.fn() };
}

/** A sub-tick that stays pending until `release` is called. */
function hangingSubTick() {
  let release: (value: string) => void = () => undefined;
  const run = vi.fn(
    () =>
      new Promise<string>((resolve) => {
        release = resolve;
      }),
  );
  return { run, release: (value = 'late') => release(value) };
}

describe('createSubTickRunner', () => {
  it('returns the results of the sub-ticks that completed, keyed by name', async () => {
    const runSubTicks = createSubTickRunner(reporter());

    await expect(
      runSubTicks({ seed: async () => ({ due: 1 }), vote: async () => 'ok' }),
    ).resolves.toEqual({ seed: { due: 1 }, vote: 'ok' });
  });

  it('reports a rejecting sub-tick without hiding the others', async () => {
    const report = reporter();
    const runSubTicks = createSubTickRunner(report);

    const results = await runSubTicks({
      broken: async () => {
        throw new Error('db down');
      },
      fine: async () => 'ok',
      syncThrow: () => {
        throw new Error('thrown before the first await');
      },
    });

    expect(results).toEqual({ fine: 'ok' });
    expect(report.failed).toHaveBeenCalledWith(
      'broken',
      expect.objectContaining({ message: 'db down' }),
    );
    expect(report.failed).toHaveBeenCalledWith(
      'syncThrow',
      expect.objectContaining({ message: 'thrown before the first await' }),
    );
  });

  it('wraps a non-Error rejection', async () => {
    const report = reporter();
    const runSubTicks = createSubTickRunner(report);

    await runSubTicks({ odd: () => Promise.reject('plain string') });

    expect(report.failed).toHaveBeenCalledWith(
      'odd',
      expect.objectContaining({ message: 'plain string' }),
    );
  });

  it('stops waiting for a hung sub-tick at its deadline while the others still complete', async () => {
    const report = reporter();
    const hung = hangingSubTick();
    const runSubTicks = createSubTickRunner(report, 30);

    const startedAt = Date.now();
    const results = await runSubTicks({ hung: hung.run, fine: async () => 'ok' });

    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(results).toEqual({ fine: 'ok' });
    expect(report.failed).toHaveBeenCalledWith('hung', expect.any(TickTimeoutError));
    expect(report.failed.mock.calls[0]?.[1].message).toBe('tick timed out after 30 ms');
  });

  it('does not start a timed-out sub-tick again until its earlier run settles', async () => {
    const report = reporter();
    const hung = hangingSubTick();
    const runSubTicks = createSubTickRunner(report, 20);

    await runSubTicks({ hung: hung.run });
    await runSubTicks({ hung: hung.run });

    expect(hung.run).toHaveBeenCalledTimes(1);
    expect(report.skipped).toHaveBeenCalledWith('hung');

    hung.release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const results = await runSubTicks({ hung: async () => 'recovered' });

    expect(results).toEqual({ hung: 'recovered' });
  });

  it('lets a sub-tick run again after it failed', async () => {
    const runSubTicks = createSubTickRunner(reporter());
    const flaky = vi.fn().mockRejectedValueOnce(new Error('once')).mockResolvedValueOnce('ok');

    await runSubTicks({ flaky });

    await expect(runSubTicks({ flaky })).resolves.toEqual({ flaky: 'ok' });
  });

  it('defaults the deadline to the worker database statement timeout', () => {
    expect(SUB_TICK_TIMEOUT_MS).toBe(10 * 60_000);
  });
});
