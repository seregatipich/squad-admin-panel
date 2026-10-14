/** Default length of the window one drop summary covers. */
const DEFAULT_INTERVAL_MS = 10_000;

/**
 * Turns a "this item was dropped" callback into at most one report per
 * window. A server that outruns its database drops lines continuously, and one
 * warning per dropped line (each of which the log sink turns into a stream
 * entry of its own) made the overload louder than the traffic that caused it.
 *
 * The first drop of a window starts its timer; when the timer fires,
 * `report` receives how many items were dropped in the window and how many
 * were queued at the last of them.
 *
 * @param report - Called once per window that had drops.
 * @param intervalMs - Window length in milliseconds.
 * @returns The callback to hand to the bounded queue as its `onDrop`.
 */
export function summarizeDrops(
  report: (summary: { dropped: number; queued: number }) => void,
  intervalMs: number = DEFAULT_INTERVAL_MS,
): (queued: number) => void {
  let dropped = 0;
  let lastQueued = 0;
  let timer: NodeJS.Timeout | null = null;
  return (queued) => {
    dropped++;
    lastQueued = queued;
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      const summary = { dropped, queued: lastQueued };
      dropped = 0;
      report(summary);
    }, intervalMs);
    timer.unref();
  };
}
