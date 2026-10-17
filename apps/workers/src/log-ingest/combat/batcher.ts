import type { DatabaseClient } from '@squad/db';
import type { CombatLookups } from './lookups.js';
import { type CombatLine, type CombatRedis, recordCombatBatch } from './store.js';

/** Lines written together once this many are waiting. */
const DEFAULT_MAX_BATCH = 100;
/** The longest a line waits for the batch to fill before it is written anyway. */
const DEFAULT_MAX_WAIT_MS = 200;
/** Lines allowed to wait for a write before new ones are dropped; the cap the per-line chain had. */
const DEFAULT_MAX_QUEUED = 500;
/**
 * Waiting lines at which damage lines start to be shed while wounds, deaths,
 * revives and vehicle kills are still accepted. A busy server logs 5-15 damage
 * lines a second (docs/components/workers/log-ingest/flows.md), and they must
 * not crowd out the lines that decide kills and teamkills (#190, #184).
 */
const DEFAULT_MAX_QUEUED_DAMAGE = 250;

export interface CombatBatcherOptions {
  /** Writes one batch, oldest line first. Must settle; a rejection is passed to `onFlushError`. */
  flush: (lines: CombatLine[]) => Promise<void>;
  /** Called with the number of waiting lines for each line dropped because that many are queued. */
  onDrop: (queued: number) => void;
  /** Receives a rejection of `flush`; the batcher carries on with the next batch. */
  onFlushError: (err: unknown) => void;
  maxBatch?: number;
  maxWaitMs?: number;
  maxQueued?: number;
  /** Waiting lines from which damage lines (`combat_damage`, `vehicle_damage`) are dropped; wounds, deaths and revives still queue up to `maxQueued`. */
  maxQueuedDamage?: number;
}

/**
 * Collects one server's combat and vehicle lines and hands them to `flush` in
 * batches: when {@link CombatBatcherOptions.maxBatch} lines are waiting or
 * {@link CombatBatcherOptions.maxWaitMs} after the first of them arrived.
 * Batches are flushed one at a time, in arrival order, so lines are recorded in
 * the order the log produced them. While a batch is being written, new lines
 * collect for the next one (which also bounds how long a busy server's writes
 * can fall behind: a large backlog becomes a few large inserts, not many small
 * ones). Once {@link CombatBatcherOptions.maxQueuedDamage} lines wait for a write,
 * further damage lines are dropped through `onDrop`; once
 * {@link CombatBatcherOptions.maxQueued} wait, every further line is. That keeps
 * memory bounded under a database stall (#63 finding 916) and sheds the
 * highest-volume, lowest-value lines first.
 */
export class CombatBatcher {
  private readonly maxBatch: number;
  private readonly maxWaitMs: number;
  private readonly maxQueued: number;
  private readonly maxQueuedDamage: number;
  private open: { lines: CombatLine[]; done: Promise<void>; settle: () => void } | null = null;
  private timer: NodeJS.Timeout | null = null;
  private tail: Promise<void> = Promise.resolve();
  private queued = 0;

  constructor(private readonly options: CombatBatcherOptions) {
    this.maxBatch = options.maxBatch ?? DEFAULT_MAX_BATCH;
    this.maxWaitMs = options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
    this.maxQueued = options.maxQueued ?? DEFAULT_MAX_QUEUED;
    this.maxQueuedDamage = Math.min(
      options.maxQueuedDamage ?? DEFAULT_MAX_QUEUED_DAMAGE,
      this.maxQueued,
    );
  }

  /** Lines waiting for a write, not counting the batch being written. */
  get queuedLines(): number {
    return this.queued;
  }

  /**
   * Queues a line for the next batch.
   *
   * @returns A promise that resolves once the batch holding the line has been
   *   written (or at once, for a dropped line); it never rejects. Track it to
   *   let a shutdown wait for the line.
   */
  add(line: CombatLine): Promise<void> {
    const cap = isDamageLine(line) ? this.maxQueuedDamage : this.maxQueued;
    if (this.queued >= cap) {
      this.options.onDrop(this.queued);
      return Promise.resolve();
    }
    this.queued++;
    if (!this.open) {
      let settle: () => void = () => undefined;
      const done = new Promise<void>((resolve) => {
        settle = resolve;
      });
      this.open = { lines: [], done, settle };
      this.timer = setTimeout(() => this.flushOpenBatch(), this.maxWaitMs);
    }
    const { lines, done } = this.open;
    lines.push(line);
    if (lines.length >= this.maxBatch) this.flushOpenBatch();
    return done;
  }

  private flushOpenBatch(): void {
    const batch = this.open;
    if (!batch) return;
    this.open = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.tail = this.tail
      .then(() => {
        this.queued -= batch.lines.length;
        return this.options.flush(batch.lines);
      })
      .catch(this.options.onFlushError)
      .then(batch.settle);
  }
}

function isDamageLine(line: CombatLine): boolean {
  return line.command.kind === 'combat_damage' || line.command.kind === 'vehicle_damage';
}

/** What {@link flushCombatLines} needs besides the lines. */
export interface FlushCombatDeps {
  db: DatabaseClient;
  redis: CombatRedis | null;
  lookups: CombatLookups;
  /** A line that could not be recorded, with the reason. */
  onLineError: (line: CombatLine, err: unknown) => void;
  /** A live-bus frame that could not be published after its event was recorded. */
  onPublishError: (err: unknown) => void;
}

/**
 * Records a batch of lines in one transaction ({@link recordCombatBatch}). If
 * that fails, each line is retried on its own so one bad line costs only itself
 * (as when every line had its own transaction); a line the first attempt had
 * already committed is a replay on the retry and changes nothing.
 */
export async function flushCombatLines(lines: CombatLine[], deps: FlushCombatDeps): Promise<void> {
  const { db, redis, lookups, onLineError, onPublishError } = deps;
  try {
    await recordCombatBatch(db, redis, lines, { lookups, onPublishError });
    return;
  } catch (err) {
    if (lines.length === 1 && lines[0]) {
      onLineError(lines[0], err);
      return;
    }
  }
  for (const line of lines) {
    try {
      await recordCombatBatch(db, redis, [line], { lookups, onPublishError });
    } catch (err) {
      onLineError(line, err);
    }
  }
}
