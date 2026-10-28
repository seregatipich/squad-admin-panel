/** One minute of one poll verb sent by one source, as the journal stores it. */
export interface PollRollupRow {
  verb: string;
  source: string;
  /** Epoch milliseconds of the start of the minute. */
  minuteStart: number;
  count: number;
  errors: number;
  p95DurationMs: number;
  maxDurationMs: number;
}

interface Bucket {
  verb: string;
  source: string;
  minuteStart: number;
  durations: number[];
  errors: number;
}

const MINUTE_MS = 60_000;

/**
 * Counts the panel's own polls per verb and per minute, so the journal can keep one row per bucket
 * instead of one per poll (about 17 000 rows a day for three servers instead of about 400 000).
 * A bucket is handed out by {@link PollRollups.add} once a poll of a later minute arrives, or by
 * {@link PollRollups.drain} when the connection ends; nothing is timer-driven, so an idle client
 * holds at most the open minute's durations (one number per poll).
 */
export class PollRollups {
  private readonly buckets = new Map<string, Bucket>();

  /**
   * Counts one finished poll.
   *
   * @param verb - The poll command (`ListPlayers`, ...).
   * @param source - Who polled (`poll`, `keepalive`).
   * @param durationMs - How long the poll took, successful or not.
   * @param failed - Whether the poll failed.
   * @param now - Epoch milliseconds the poll finished at.
   * @returns The buckets of earlier minutes, now complete.
   */
  add(
    verb: string,
    source: string,
    durationMs: number,
    failed: boolean,
    now: number = Date.now(),
  ): PollRollupRow[] {
    const minuteStart = Math.floor(now / MINUTE_MS) * MINUTE_MS;
    const closed = this.takeBefore(minuteStart);
    const key = `${source}\u0000${verb}`;
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { verb, source, minuteStart, durations: [], errors: 0 };
      this.buckets.set(key, bucket);
    }
    bucket.durations.push(durationMs);
    if (failed) bucket.errors += 1;
    return closed;
  }

  /** Hands out every open bucket, for a connection that ends. */
  drain(): PollRollupRow[] {
    return this.takeBefore(Number.POSITIVE_INFINITY);
  }

  private takeBefore(minuteStart: number): PollRollupRow[] {
    const rows: PollRollupRow[] = [];
    for (const [key, bucket] of this.buckets) {
      if (bucket.minuteStart >= minuteStart) continue;
      this.buckets.delete(key);
      rows.push(toRow(bucket));
    }
    return rows;
  }
}

function toRow(bucket: Bucket): PollRollupRow {
  const sorted = [...bucket.durations].sort((a, b) => a - b);
  const p95Index = Math.max(Math.ceil(sorted.length * 0.95) - 1, 0);
  return {
    verb: bucket.verb,
    source: bucket.source,
    minuteStart: bucket.minuteStart,
    count: sorted.length,
    errors: bucket.errors,
    p95DurationMs: sorted[p95Index] as number,
    maxDurationMs: sorted[sorted.length - 1] as number,
  };
}
