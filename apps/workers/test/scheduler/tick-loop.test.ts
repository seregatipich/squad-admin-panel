import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTickLoop } from '../../src/scheduler/tick-loop.js';

const INTERVAL_MS = 30_000;

describe('startTickLoop (regression #999)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('never starts a tick while the previous one is still running', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const tick = vi.fn(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      // A slow tick, e.g. a scheduled restart waiting on containerStop.
      await new Promise((resolve) => setTimeout(resolve, 2.5 * INTERVAL_MS));
      inFlight -= 1;
    });
    const loop = startTickLoop({ tick, intervalMs: INTERVAL_MS, onError: vi.fn() });

    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(tick).toHaveBeenCalledTimes(1);
    // Two more intervals elapse while the first tick is still running.
    await vi.advanceTimersByTimeAsync(2.5 * INTERVAL_MS);
    expect(tick).toHaveBeenCalledTimes(1);
    // The next tick starts one interval after the slow one settled.
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(tick).toHaveBeenCalledTimes(2);
    expect(maxInFlight).toBe(1);
    loop.stop();
  });

  it('keeps ticking after a failed tick and reports the error', async () => {
    const onError = vi.fn();
    const tick = vi.fn().mockRejectedValueOnce(new Error('db down')).mockResolvedValue(undefined);
    const loop = startTickLoop({ tick, intervalMs: INTERVAL_MS, onError });

    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(tick).toHaveBeenCalledTimes(2);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'db down' }));
    loop.stop();
  });

  it('stops scheduling once stopped, including after an in-flight tick settles', async () => {
    let finish: () => void = () => undefined;
    const tick = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const loop = startTickLoop({ tick, intervalMs: INTERVAL_MS, onError: vi.fn() });

    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    loop.stop();
    finish();
    await vi.advanceTimersByTimeAsync(5 * INTERVAL_MS);
    expect(tick).toHaveBeenCalledTimes(1);
  });

  it('waitForCurrentTick resolves only after the in-flight tick settles', async () => {
    let resolveTick = null as (() => void) | null;
    const controller = startTickLoop({
      tick: () =>
        new Promise<void>((resolve) => {
          resolveTick = resolve;
        }),
      intervalMs: INTERVAL_MS,
      onError: () => {},
    });

    await vi.advanceTimersByTimeAsync(INTERVAL_MS);

    let settled = false;
    const waited = controller.waitForCurrentTick().then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    resolveTick?.();
    await waited;
    expect(settled).toBe(true);
  });

  it('waitForCurrentTick resolves immediately when no tick is running', async () => {
    const controller = startTickLoop({
      tick: async () => {},
      intervalMs: INTERVAL_MS,
      onError: () => {},
    });
    await expect(controller.waitForCurrentTick()).resolves.toBeUndefined();
  });
});

describe('startTickLoop overrun report', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('reports a tick that outlives overrunMs once, without starting a second tick', async () => {
    const onOverrun = vi.fn();
    const tick = vi.fn(() => new Promise<void>(() => undefined));
    const loop = startTickLoop({
      tick,
      intervalMs: INTERVAL_MS,
      onError: vi.fn(),
      overrunMs: 60_000,
      onOverrun,
    });

    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(onOverrun).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onOverrun).toHaveBeenCalledTimes(1);
    expect(onOverrun).toHaveBeenCalledWith(60_000);
    await vi.advanceTimersByTimeAsync(10 * INTERVAL_MS);
    expect(tick).toHaveBeenCalledTimes(1);
    expect(onOverrun).toHaveBeenCalledTimes(1);
    loop.stop();
  });

  it('does not report a tick that settles within overrunMs', async () => {
    const onOverrun = vi.fn();
    const loop = startTickLoop({
      tick: vi.fn(async () => undefined),
      intervalMs: INTERVAL_MS,
      onError: vi.fn(),
      overrunMs: 60_000,
      onOverrun,
    });

    await vi.advanceTimersByTimeAsync(5 * INTERVAL_MS);
    expect(onOverrun).not.toHaveBeenCalled();
    loop.stop();
  });
});
