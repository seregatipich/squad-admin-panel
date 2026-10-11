/**
 * A serialized `.then()` chain with a bounded queue depth, used to keep one
 * server's chat ingestion ordered without letting a flood grow the backlog
 * (and everything each pending closure keeps alive) without bound.
 *
 * Workers do not depend on each other, so this mirrors the helper of the same
 * name in worker-log-ingest instead of importing it.
 */
export class BoundedChain {
  private tail: Promise<void> = Promise.resolve();
  private depth = 0;

  /**
   * @param maxDepth - most items that may wait behind the one in flight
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
