/**
 * The pending-entry reclaim sweep of a Redis consumer group, with a dead-letter exit for poison
 * entries. It walks every `XAUTOCLAIM` page and gives up on an entry that keeps failing, so poison
 * entries cannot fill the window and starve newer entries that failed transiently.
 */
import { STREAM_NAME } from '@squad/shared-types';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';

/** Deliveries after which an entry that keeps failing is moved to the dead-letter stream. */
export const DEFAULT_MAX_DELIVERIES = 10;
/**
 * Age (from the millisecond timestamp in its id) after which an entry is dead-lettered even though
 * every entry of its sweep failed: past it, an outage is no longer a plausible explanation.
 */
export const OUTAGE_GRACE_MS = 60 * 60 * 1000;
/** Approximate cap on the dead-letter stream (`XADD ... MAXLEN ~`). */
export const DEAD_LETTER_MAX_LEN = 10_000;
/** `XAUTOCLAIM` pages one sweep walks at most, so a huge backlog cannot stall the consumer loop. */
const DEFAULT_MAX_PAGES = 20;

export interface ReclaimOptions {
  stream: string;
  group: string;
  consumer: string;
  /** Only entries pending (undelivered or unacked) for longer than this are claimed. */
  minIdleMs: number;
  /** Entries claimed per `XAUTOCLAIM` page. */
  batchSize: number;
  /**
   * An entry whose delivery count has reached this value and whose handler fails again is
   * dead-lettered. Defaults to {@link DEFAULT_MAX_DELIVERIES}.
   */
  maxDeliveries?: number | undefined;
  /** Pages walked per sweep; defaults to 20. */
  maxPages?: number;
  /** Dead-letter stream; defaults to `events:dlq`. */
  deadLetterStream?: string;
}

/**
 * One dead-lettered entry. Entry ids are unique only within their stream, so a consumer of the
 * dead-letter stream must identify a record by `stream` and `entry_id` together.
 */
export interface DeadLetterEntry {
  stream: string;
  group: string;
  id: string;
  fields: string[];
  deliveries: number;
  /** Why the entry was given up on: the handler's error message, or the delivery-limit notice. */
  reason: string;
}

/**
 * Copies an entry to the capped dead-letter stream and acknowledges it in its own group, so it
 * leaves the pending list. The copy is written first: a crash in between leaves the entry pending
 * and the next sweep dead-letters it again (at worst a duplicate DLQ record, never a lost entry).
 *
 * The record's fields are `stream`, `group`, `entry_id`, `deliveries`, `reason`,
 * `dead_lettered_at` and `fields` (the original flat field list as a JSON array).
 */
export async function deadLetterEntry(
  redis: Pick<Redis, 'xadd' | 'xack'>,
  log: Pick<Logger, 'warn'>,
  entry: DeadLetterEntry,
  deadLetterStream: string = STREAM_NAME.eventsDlq(),
): Promise<void> {
  await redis.xadd(
    deadLetterStream,
    'MAXLEN',
    '~',
    DEAD_LETTER_MAX_LEN,
    '*',
    'stream',
    entry.stream,
    'group',
    entry.group,
    'entry_id',
    entry.id,
    'deliveries',
    String(entry.deliveries),
    'reason',
    entry.reason,
    'dead_lettered_at',
    new Date().toISOString(),
    'fields',
    JSON.stringify(entry.fields),
  );
  await redis.xack(entry.stream, entry.group, entry.id);
  log.warn(
    {
      stream: entry.stream,
      group: entry.group,
      id: entry.id,
      deliveries: entry.deliveries,
      reason: entry.reason,
    },
    'stream entry dead-lettered after repeated failures',
  );
}

/** Creation time of a stream entry, from the millisecond part of its id. */
function entryTimestampMs(id: string): number {
  return Number(id.split('-')[0]);
}

/** Delivery count of one pending entry, or `0` when it is no longer pending. */
async function deliveryCount(
  redis: Pick<Redis, 'xpending'>,
  stream: string,
  group: string,
  id: string,
): Promise<number> {
  const rows = (await redis.xpending(stream, group, id, id, 1)) as [
    string,
    string,
    number,
    number,
  ][];
  return rows[0]?.[3] ?? 0;
}

/**
 * Walks the pending list of `stream`/`group` and hands every entry idle longer than
 * `minIdleMs` to `handle`, whichever (possibly dead) consumer it was delivered to.
 *
 * Unlike a single `XAUTOCLAIM`, the sweep follows the returned cursor to the end (bounded by
 * `maxPages`), so the entries behind a block of poison entries are still reached. An entry the
 * handler fails on is left pending for the next sweep, except that one whose delivery count has
 * reached `maxDeliveries` is dead-lettered with the handler's error. An entry already past the
 * limit when it is claimed (the process died while handling it, so no error was seen) is
 * dead-lettered without a further attempt.
 *
 * A sweep in which at least two entries were attempted and every one failed is taken for an
 * outage of what the handler depends on (Postgres, the bridge), not for poison entries: the entry
 * is not dead-lettered and its delivery count is held where it was (`XCLAIM ... RETRYCOUNT`), so
 * minutes of downtime do not lose every pending event. An entry older than {@link OUTAGE_GRACE_MS}
 * is dead-lettered regardless.
 *
 * A failed `XAUTOCLAIM` (for instance `NOGROUP`) rejects, so the caller decides how to recover;
 * a failing `handle` never rejects.
 *
 * @param handle - Processes one entry and acknowledges it itself (the consumers' `processEntry`).
 * @returns How many claimed entries were handed to `handle` or dead-lettered.
 */
export async function reclaimPendingEntries(
  redis: Pick<Redis, 'xautoclaim' | 'xpending' | 'xadd' | 'xack' | 'xclaim'>,
  log: Pick<Logger, 'warn' | 'error'>,
  opts: ReclaimOptions,
  handle: (id: string, fields: string[]) => Promise<void>,
): Promise<number> {
  const {
    stream,
    group,
    consumer,
    minIdleMs,
    batchSize,
    maxDeliveries = DEFAULT_MAX_DELIVERIES,
    maxPages = DEFAULT_MAX_PAGES,
    deadLetterStream,
  } = opts;
  let cursor = '0-0';
  let claimed = 0;
  let attempted = 0;
  let succeeded = 0;
  const failedAtLimit: { entry: DeadLetterEntry; message: string }[] = [];
  for (let page = 0; page < maxPages; page += 1) {
    const [next, entries] = (await redis.xautoclaim(
      stream,
      group,
      consumer,
      minIdleMs,
      cursor,
      'COUNT',
      batchSize,
    )) as [string, [string, string[]][], string[]];
    for (const [id, fields] of entries) {
      claimed += 1;
      const deliveries = await deliveryCount(redis, stream, group, id);
      const entry = { stream, group, id, fields, deliveries };
      try {
        if (deliveries > maxDeliveries) {
          await deadLetterEntry(
            redis,
            log,
            { ...entry, reason: `delivered ${deliveries} times without completing` },
            deadLetterStream,
          );
          continue;
        }
        attempted += 1;
        await handle(id, fields);
        succeeded += 1;
      } catch (err) {
        const message = (err as Error).message;
        log.error(
          { err: message, stream, group, id, deliveries },
          'reclaimed entry processing failed; left pending for the next reclaim sweep',
        );
        if (deliveries >= maxDeliveries) {
          failedAtLimit.push({ entry: { ...entry, reason: message }, message });
        }
      }
    }
    if (next === '0-0') break;
    cursor = next;
  }

  const systemic = attempted >= 2 && succeeded === 0;
  for (const { entry } of failedAtLimit) {
    if (systemic && Date.now() - entryTimestampMs(entry.id) < OUTAGE_GRACE_MS) {
      log.warn(
        { stream, group, id: entry.id, deliveries: entry.deliveries },
        'every entry of the sweep failed; not dead-lettering, assuming an outage',
      );
      // Takes back this sweep's delivery, so the outage does not push the entry past the limit.
      await redis
        .xclaim(stream, group, consumer, 0, entry.id, 'JUSTID', 'RETRYCOUNT', entry.deliveries - 1)
        .catch((claimErr: Error) =>
          log.error(
            { err: claimErr.message, stream, group, id: entry.id },
            'holding the delivery count failed',
          ),
        );
      continue;
    }
    await deadLetterEntry(redis, log, entry, deadLetterStream).catch((dlqErr: Error) =>
      log.error(
        { err: dlqErr.message, stream, group, id: entry.id },
        'dead-lettering failed; entry stays pending',
      ),
    );
  }
  return claimed;
}
