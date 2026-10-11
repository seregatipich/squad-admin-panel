/**
 * A serialized `.then()` chain with a bounded queue depth.
 *
 * The plain pattern (`chain = chain.then(() => work())`) has no backpressure:
 * when work arrives faster than it drains (a flood of chat lines, say), the
 * chain of pending `.then()` callbacks, plus everything each closure keeps
 * alive, grows without bound. `BoundedChain` keeps ordered, one-at-a-time
 * processing but caps how many items may be queued: once at capacity,
 * `enqueue` drops the new item and reports it through `onDrop`, so memory stays
 * bounded under sustained load.
 */
export class BoundedChain {
  private tail: Promise<void> = Promise.resolve();
  private depth = 0;

  /**
   * @param maxDepth - most items that may be queued, the one in flight included
   * @param onDrop - called with the current depth when an item is dropped
   */
  constructor(
    private readonly maxDepth: number,
    private readonly onDrop: (queued: number) => void,
  ) {}

  /** Number of items queued, including the one in flight (0 when idle). */
  get queued(): number {
    return this.depth;
  }

  /**
   * Queues `work`, running it after every previously enqueued item settles.
   * At `maxDepth` the item is dropped and reported through `onDrop` instead of
   * being appended.
   *
   * @param work - the job; started only when its turn comes
   * @param onError - receives a rejection of `work`; the chain carries on with the next item
   */
  enqueue(work: () => Promise<unknown>, onError: (err: unknown) => void): void {
    if (this.depth >= this.maxDepth) {
      this.onDrop(this.depth);
      return;
    }
    this.depth++;
    this.tail = this.tail
      .then(() => work())
      .catch(onError)
      .then(() => {
        this.depth--;
      });
  }
}
