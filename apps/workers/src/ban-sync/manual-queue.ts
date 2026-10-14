import { BAN_SYNC_MANUAL_STREAM, parseJson } from '@squad/shared-types';
import { runStreamConsumer } from '@squad/worker-kit';
import type Redis from 'ioredis';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { SyncReport } from './sync-source.js';
import { type DueSource, syncExclusively } from './tick.js';

/** Stream the API's `POST /api/v1/ban-sources/:id/sync` appends manual sync jobs to. */
export const MANUAL_STREAM = BAN_SYNC_MANUAL_STREAM;
/** Consumer group every ban-sync process shares on {@link MANUAL_STREAM}. */
export const MANUAL_GROUP = 'ban-sync';
/**
 * A job pending this long is reclaimed via XAUTOCLAIM: it was delivered to a
 * consumer that died (or restarted under the same name) before acking it.
 */
const RECLAIM_MIN_IDLE_MS = 60_000;
const RECLAIM_BATCH_SIZE = 20;

/** A job without a usable `source_id` is malformed and acked without a sync. */
const manualJobSchema = z.object({
  source_id: z.string().min(1),
  actor_player_id: z.string().nullable().optional(),
  request_id: z.string().optional(),
  enqueued_at: z.string().optional(),
});

type ManualJob = z.infer<typeof manualJobSchema>;

export interface ManualQueueDeps {
  /**
   * Connection dedicated to the consumer: its `XREADGROUP` blocks, so heartbeat and diag writes
   * never queue behind it, and shutdown can end the read by closing it.
   */
  redis: Redis;
  consumer: string;
  blockMs: number;
  loadSource: (sourceId: string) => Promise<DueSource | null>;
  syncOne: (source: DueSource) => Promise<SyncReport>;
  /** Sources being synced right now, shared with the scheduled tick (#853). */
  inFlight: Set<string>;
  /** Called after a manual sync ran, e.g. to clear the source's backoff. */
  onSynced?: (source: DueSource, report: SyncReport) => void;
  log: Pick<Logger, 'info' | 'warn' | 'error'>;
  shouldStop: () => boolean;
  /** Called at the start of every loop iteration; feeds the heartbeat progress gate. */
  onIteration?: () => void;
}

function parseJob(fields: string[]): ManualJob | null {
  const idx = fields.indexOf('job');
  const raw = idx >= 0 ? fields[idx + 1] : undefined;
  if (!raw) return null;
  try {
    return parseJson(manualJobSchema, raw, 'bansync:manual job');
  } catch {
    return null;
  }
}

async function runJob(deps: ManualQueueDeps, entryId: string, job: ManualJob): Promise<void> {
  const source = await deps.loadSource(job.source_id);
  if (!source) {
    deps.log.warn({ sourceId: job.source_id }, 'manual sync requested for unknown source');
    return;
  }
  // A redelivered or replayed job is satisfied by any sync that ran after it
  // was queued, so it never downloads the feed again.
  const enqueuedAt = job.enqueued_at ? new Date(job.enqueued_at) : null;
  if (enqueuedAt && source.lastSyncAt && source.lastSyncAt >= enqueuedAt) {
    deps.log.info({ sourceId: source.id, entryId }, 'manual ban-sync already satisfied');
    return;
  }
  // Manual sync bypasses the due-time check and the in-memory backoff map —
  // but never runs next to a sync of the same source already under way,
  // which would race it on the same rows.
  const report = await syncExclusively(deps.inFlight, source, deps.syncOne);
  if (!report) {
    deps.log.info({ sourceId: source.id }, 'manual ban-sync skipped: source already syncing');
    return;
  }
  deps.onSynced?.(source, report);
  deps.log.info({ sourceId: source.id, ...report }, 'manual ban-sync');
}

/**
 * Consumes manual sync jobs from {@link MANUAL_STREAM} until `shouldStop`, through the shared
 * `runStreamConsumer` loop.
 *
 * The group is created at the start of the stream (`0`), so jobs the API queued before the worker
 * first created it are still run; replaying one is harmless because a job already satisfied by a
 * later sync is acked without syncing again. A job without a usable `source_id` is acked without
 * a sync, and so is one whose sync fails: the failure is recorded on the source like any other
 * and the scheduled tick retries it, so redelivering the job would add nothing.
 */
export function runManualQueueLoop(deps: ManualQueueDeps): Promise<void> {
  return runStreamConsumer({
    redis: deps.redis,
    log: deps.log,
    group: MANUAL_GROUP,
    consumer: deps.consumer,
    discoverStreams: async () => [MANUAL_STREAM],
    bootStartId: '0',
    blockMs: deps.blockMs,
    reclaimMinIdleMs: RECLAIM_MIN_IDLE_MS,
    reclaimBatchSize: RECLAIM_BATCH_SIZE,
    reclaimIntervalMs: 0,
    parse: (_stream, fields) => parseJob(fields),
    handle: async (job, _stream, entryId) => {
      try {
        await runJob(deps, entryId, job);
      } catch (err) {
        deps.log.error({ err: (err as Error).message, entryId }, 'manual ban-sync failed');
      }
    },
    shouldStop: deps.shouldStop,
    onIteration: deps.onIteration,
  });
}
