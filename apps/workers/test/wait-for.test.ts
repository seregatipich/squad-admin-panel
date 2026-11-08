import { describe, expect, it, vi } from 'vitest';
import { waitFor, waitForValue } from './_shared/wait-for.js';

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

describe('waitForValue', () => {
  it('returns the first value the accept callback approves', async () => {
    let calls = 0;
    const rows = await waitForValue(
      async () => Array.from({ length: ++calls }),
      (value) => value.length === 3,
    );
    expect(rows).toHaveLength(3);
    expect(calls).toBe(3);
  });

  it('throws "condition not met in time" when no value is approved in time', async () => {
    await expect(
      waitForValue(
        () => 1,
        (value) => value > 1,
        50,
        5,
      ),
    ).rejects.toThrow('condition not met in time');
  });
});
