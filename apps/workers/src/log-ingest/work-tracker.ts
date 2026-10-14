/**
 * Remembers the fire-and-forget work a worker has in flight so shutdown can
 * wait for it before closing the connections that work still uses.
 */
export class WorkTracker {
  private readonly pending = new Set<Promise<unknown>>();

  /**
   * Registers `work` until it settles.
   *
   * @param work - a promise the caller keeps handling (a rejection is still the caller's to catch)
   * @returns `work` itself
   */
  track<T>(work: Promise<T>): Promise<T> {
    this.pending.add(work);
    const forget = () => this.pending.delete(work);
    work.then(forget, forget);
    return work;
  }

  /** Number of tracked promises that have not settled yet. */
  get size(): number {
    return this.pending.size;
  }

  /**
   * Waits for everything tracked so far, giving up after `timeoutMs`.
   *
   * @param timeoutMs - longest wait; the work keeps running after it elapses
   * @returns `true` when all tracked work settled, `false` when the wait timed out
   */
  async drain(timeoutMs: number): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
    });
    // Work tracked while waiting (a handler enqueuing a follow-up) is awaited too.
    const settled = async (): Promise<true> => {
      while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
      return true;
    };
    try {
      return await Promise.race([settled(), timedOut]);
    } finally {
      clearTimeout(timer);
    }
  }
}
