/**
 * The consumer-group loop every stream-reading worker needs: discover the streams, create the
 * group on each, reclaim stale pending entries, read new ones, and run a handler under the
 * at-least-once rules (dedup key checked before and set after the side effect, `XACK` last).
 * Kept in one place so a fix to the loop reaches log-ingest, automation and discord alike.
 */
import { DEDUP_KEY, DEDUP_TTL_SECONDS } from '@squad/shared-types';
import type Redis from 'ioredis';
import type { Logger } from 'pino';
import { discoverEventStreams, ensureConsumerGroup } from './event-streams.js';
import { reclaimPendingEntries } from './stream-reclaim.js';

/** How long one `XREADGROUP` call blocks waiting for new entries. */
const DEFAULT_BLOCK_MS = 1_000;
/** Entries read per `XREADGROUP` call. */
const DEFAULT_BATCH_SIZE = 50;
/**
 * An entry delivered but unacked for longer than this is reclaimed with `XAUTOCLAIM`, whichever
 * (possibly dead) consumer it was delivered to, so an entry orphaned by a crash or left pending
 * after a failed handler is retried.
 */
export const DEFAULT_RECLAIM_MIN_IDLE_MS = 30_000;
const DEFAULT_RECLAIM_BATCH_SIZE = 50;
const DEFAULT_RECLAIM_INTERVAL_MS = 30_000;
/** How often the stream set is re-discovered (a keyspace `SCAN`, so not on every read). */
const DEFAULT_STREAM_REFRESH_MS = 30_000;
/** Pause after a failed discovery or poll, so a Redis outage does not turn into a hot loop. */
const FAILURE_PAUSE_MS = 1_000;

/** What a handler resolves to: nothing when it finished the entry, `'retry'` to see it again. */
// biome-ignore lint/suspicious/noConfusingVoidType: handlers that finish an entry return nothing, so `Promise<void>` must stay assignable
export type StreamEntryOutcome = void | 'retry';

export interface StreamConsumerOptions<Entry> {
  /**
   * A connection of its own: `XREADGROUP` blocks, and on a shared ioredis connection every other
   * command would queue behind the block.
   */
  redis: Redis;
  log: Pick<Logger, 'warn' | 'error'>;
  group: string;
  consumer: string;
  /** Streams to read, re-evaluated every `streamRefreshMs`; defaults to {@link discoverEventStreams}. */
  discoverStreams?: ((redis: Redis) => Promise<string[]>) | undefined;
  /**
   * Reads the typed entry out of the raw field list. `null` marks a malformed entry, which is
   * logged and acked without a handler run.
   */
  parse: (stream: string, fields: string[]) => Entry | null;
  /**
   * The key of the `dedup:<group>:<key>` marker for this entry, for handlers that are not
   * idempotent themselves; `null` runs the handler without one. An entry whose marker exists was
   * fully handled by an earlier delivery and is only acked.
   */
  dedupKey?: ((entry: Entry, stream: string, id: string) => string | null) | undefined;
  /**
   * Processes one entry. Resolving acks it (and sets its dedup marker), rejecting leaves it
   * pending for the reclaim sweep, and resolving to `'retry'` leaves it pending without an error.
   */
  handle: (entry: Entry, stream: string, id: string) => Promise<StreamEntryOutcome>;
  /** Polled once per loop iteration; the loop returns once this is true. */
  shouldStop: () => boolean;
  /**
   * Called at the start of every loop iteration, i.e. each time the previous one ran to its end:
   * an empty blocking read, a handled batch and a failed poll all count, an iteration stuck inside
   * a handler or a Redis call does not. The worker feeds its heartbeat progress gate from it.
   */
  onIteration?: (() => void | Promise<void>) | undefined;
  /**
   * Where the group of a stream present at the first successful discovery starts: `'$'` (default)
   * skips the history a first start would otherwise replay, `'0'` delivers all of it. Streams
   * found later always start at `'0'`, so the entry that created one is delivered.
   */
  bootStartId?: '$' | '0';
  blockMs?: number;
  batchSize?: number;
  reclaimMinIdleMs?: number;
  reclaimBatchSize?: number;
  /** How often the reclaim sweep runs; it always runs on the first iteration. */
  reclaimIntervalMs?: number;
  /** Deliveries after which a failing entry is dead-lettered; see {@link reclaimPendingEntries}. */
  maxDeliveries?: number | undefined;
  /**
   * Stream a dead-lettered entry is copied to; defaults to `events:dlq`, see
   * {@link reclaimPendingEntries}. Records from many source streams share one dead-letter stream
   * and entry ids are unique only within a stream, so a record is identified by its `stream` and
   * `entry_id` fields together.
   */
  deadLetterStream?: string | undefined;
  streamRefreshMs?: number | undefined;
  /** Clock of the discovery and reclaim timers; injectable for tests. */
  now?: () => number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms).unref?.();
  });
}

/**
 * Handles one entry: parse, dedup check, handler, dedup marker, `XACK`. Any rejection propagates
 * before the marker is written, so the entry stays pending and the reclaim sweep retries it.
 */
async function processEntry<Entry>(
  opts: StreamConsumerOptions<Entry>,
  stream: string,
  id: string,
  fields: string[],
): Promise<void> {
  const { redis, group } = opts;
  const entry = opts.parse(stream, fields);
  if (entry === null) {
    opts.log.warn({ stream, id, group }, 'malformed stream entry; acked without handling');
    await redis.xack(stream, group, id);
    return;
  }
  const dedupKey = opts.dedupKey?.(entry, stream, id) ?? null;
  const marker = dedupKey === null ? null : DEDUP_KEY(group, dedupKey);
  if (marker && (await redis.get(marker))) {
    await redis.xack(stream, group, id);
    return;
  }
  if ((await opts.handle(entry, stream, id)) === 'retry') return;
  if (marker) await redis.set(marker, '1', 'EX', DEDUP_TTL_SECONDS, 'NX');
  await redis.xack(stream, group, id);
}

async function processEntrySafely<Entry>(
  opts: StreamConsumerOptions<Entry>,
  stream: string,
  id: string,
  fields: string[],
): Promise<void> {
  try {
    await processEntry(opts, stream, id, fields);
  } catch (err) {
    opts.log.error(
      { err: (err as Error).message, stream, id, group: opts.group },
      'stream entry processing failed; left pending for the reclaim sweep',
    );
  }
}

/**
 * Reclaims the idle pending entries of one stream and processes each like a fresh one.
 *
 * @returns `false` when Redis answered `NOGROUP` (the stream was deleted, so its group is gone
 *   and must be created again), `true` otherwise.
 */
async function reclaimStreamPending<Entry>(
  opts: StreamConsumerOptions<Entry>,
  stream: string,
): Promise<boolean> {
  try {
    await reclaimPendingEntries(
      opts.redis,
      opts.log,
      {
        stream,
        group: opts.group,
        consumer: opts.consumer,
        minIdleMs: opts.reclaimMinIdleMs ?? DEFAULT_RECLAIM_MIN_IDLE_MS,
        batchSize: opts.reclaimBatchSize ?? DEFAULT_RECLAIM_BATCH_SIZE,
        maxDeliveries: opts.maxDeliveries,
        ...(opts.deadLetterStream ? { deadLetterStream: opts.deadLetterStream } : {}),
      },
      (id, fields) => processEntry(opts, stream, id, fields),
    );
  } catch (err) {
    const message = (err as Error).message;
    if (message.includes('NOGROUP')) return false;
    opts.log.warn({ stream, group: opts.group, err: message }, 'xautoclaim failed');
  }
  return true;
}

/**
 * A consumer-group reader over a changing set of Redis streams: discovers the streams, creates
 * the group on each, reclaims stale pending entries, reads new ones and hands each to `handle`.
 *
 * Nothing inside an iteration rejects this function: a failing discovery keeps the previous
 * stream set, a failing group creation skips that stream until the next iteration, a `NOGROUP`
 * error (Redis lost the stream or its group) forgets the created groups so they are re-created,
 * and a failing entry stays pending for the reclaim sweep.
 *
 * Groups for the streams that exist when the first discovery succeeds start at `bootStartId`.
 * Every other stream, including each one found after a first discovery that saw none, starts at
 * `'0'`: it was created by the XADD of a new server's first event, which must be delivered.
 * Redelivery of an already-handled entry is harmless because handlers are idempotent or deduped.
 *
 * @param opts - See {@link StreamConsumerOptions}.
 * @returns Resolves once `shouldStop` returns true.
 */
export async function runStreamConsumer<Entry>(opts: StreamConsumerOptions<Entry>): Promise<void> {
  const {
    redis,
    group,
    consumer,
    log,
    shouldStop,
    discoverStreams = discoverEventStreams,
    bootStartId = '$',
    blockMs = DEFAULT_BLOCK_MS,
    batchSize = DEFAULT_BATCH_SIZE,
    reclaimIntervalMs = DEFAULT_RECLAIM_INTERVAL_MS,
    streamRefreshMs = DEFAULT_STREAM_REFRESH_MS,
    now = Date.now,
  } = opts;

  const groupsCreated = new Set<string>();
  // Streams present at the first successful discovery whose group is still to be created.
  let bootStreams: Set<string> | null = null;
  let streams: string[] = [];
  let nextDiscoveryAt = Number.NEGATIVE_INFINITY;
  let nextReclaimAt = Number.NEGATIVE_INFINITY;

  while (!shouldStop()) {
    await opts.onIteration?.();
    if (now() >= nextDiscoveryAt) {
      try {
        streams = await discoverStreams(redis);
        bootStreams ??= new Set(streams);
        nextDiscoveryAt = now() + streamRefreshMs;
      } catch (err) {
        log.error({ err: (err as Error).message, group }, 'stream discovery failed');
        if (streams.length === 0) {
          await sleep(FAILURE_PAUSE_MS);
          continue;
        }
      }
    }

    const readable: string[] = [];
    for (const stream of streams) {
      if (!groupsCreated.has(stream)) {
        try {
          await ensureConsumerGroup(
            redis,
            stream,
            group,
            bootStreams?.has(stream) ? bootStartId : '0',
          );
          groupsCreated.add(stream);
          bootStreams?.delete(stream);
        } catch (err) {
          log.error(
            { err: (err as Error).message, stream, group },
            'consumer group creation failed; stream skipped until the next iteration',
          );
          continue;
        }
      }
      readable.push(stream);
    }
    if (readable.length === 0) {
      await sleep(blockMs);
      continue;
    }

    // Reclaim before reading: an entry orphaned by a crashed consumer (this process's own
    // previous incarnation included) is never re-delivered by the `>` read under a new name.
    if (now() >= nextReclaimAt) {
      nextReclaimAt = now() + reclaimIntervalMs;
      for (const stream of readable) {
        if (!(await reclaimStreamPending(opts, stream))) groupsCreated.delete(stream);
      }
    }

    try {
      const res = (await redis.xreadgroup(
        'GROUP',
        group,
        consumer,
        'COUNT',
        batchSize,
        'BLOCK',
        blockMs,
        'STREAMS',
        ...readable,
        ...readable.map(() => '>'),
      )) as [string, [string, string[]][]][] | null;
      for (const [stream, entries] of res ?? []) {
        for (const [id, fields] of entries) await processEntrySafely(opts, stream, id, fields);
      }
    } catch (err) {
      // Shutdown may close the connection under the blocked read to end it at once.
      if (shouldStop()) return;
      const message = (err as Error).message;
      log.error({ err: message, group }, 'stream poll iteration failed');
      // A stream was deleted (its group went with it) and maybe re-created by a later XADD: the
      // multiplexed XREADGROUP then rejects NOGROUP for every stream.
      if (message.includes('NOGROUP')) groupsCreated.clear();
      await sleep(FAILURE_PAUSE_MS);
    }
  }
}
