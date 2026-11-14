import { describe, expect, it, vi } from 'vitest';
import { waitFor } from './wait-for.js';

describe('waitFor', () => {
  it('resolves as soon as a synchronous probe holds', async () => {
    let calls = 0;
    await waitFor(() => ++calls >= 3);
    expect(calls).toBe(3);
  });

  it('awaits an asynchronous probe', async () => {
    let calls = 0;
    await waitFor(async () => ++calls >= 2);
    expect(calls).toBe(2);
  });

  it('throws "condition not met in time" once the timeout passes', async () => {
    await expect(waitFor(() => false, 50, 5)).rejects.toThrow('condition not met in time');
  });

  it('polls on the given interval', async () => {
    const probe = vi.fn(() => false);
    await expect(waitFor(probe, 100, 40)).rejects.toThrow('condition not met in time');
    expect(probe.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it('advances fake timers by itself while it polls', async () => {
    vi.useFakeTimers();
    try {
      let ready = false;
      setTimeout(() => {
        ready = true;
      }, 500);
      await waitFor(() => ready, 2_000);
      expect(ready).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
