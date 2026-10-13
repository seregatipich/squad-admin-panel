import { vi } from 'vitest';

/**
 * Waits until `probe` returns `true`, polling every `intervalMs`, and throws
 * `condition not met in time` once `timeoutMs` has passed.
 *
 * Use it instead of a fixed `sleep()` whenever a test waits for something a
 * background loop or socket will do: it returns as soon as the condition holds
 * and gives a loaded machine the whole timeout instead of a guess. It is built
 * on `vi.waitFor`, so under fake timers the clock advances by itself while it
 * polls.
 *
 * It cannot prove that something does NOT happen. For an absence proof, wait
 * for a later marker the code under test produces (another poll, a frame sent
 * after the one that must be ignored) and assert the absence once the marker
 * has arrived, or use fake timers.
 *
 * @param probe - Returns whether the awaited condition holds; may be async.
 * @param timeoutMs - How long to keep polling before giving up.
 * @param intervalMs - Delay between two probes.
 * @throws Error `condition not met in time` when the timeout passes first.
 */
export async function waitFor(
  probe: () => boolean | Promise<boolean>,
  timeoutMs = 6_000,
  intervalMs = 10,
): Promise<void> {
  await vi.waitFor(
    async () => {
      if (!(await probe())) throw new Error('condition not met in time');
    },
    { timeout: timeoutMs, interval: intervalMs },
  );
}
