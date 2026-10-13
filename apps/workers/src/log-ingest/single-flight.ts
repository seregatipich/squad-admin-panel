/**
 * Wraps `task` so a call made while a previous call is still running is
 * skipped instead of overlapping it. For periodic jobs whose run can outlast
 * their interval.
 *
 * @param task - the job; a rejection is passed to the caller of that run
 * @returns a function that resolves `true` when it ran `task` to completion and `false` when it skipped
 */
export function singleFlight(task: () => Promise<void>): () => Promise<boolean> {
  let running = false;
  return async () => {
    if (running) return false;
    running = true;
    try {
      await task();
      return true;
    } finally {
      running = false;
    }
  };
}
