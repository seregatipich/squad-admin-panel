import { BAN_SYNC_MANUAL_STREAM, parseJson } from '@squad/shared-types';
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
  /** Connection used for XGROUP, XAUTOCLAIM and XACK. */
  redis: Pick<Redis, 'xgroup' | 'xack' | 'xautoclaim'>;
  /**
   * Connection dedicated to the blocking XREADGROUP, so heartbeat and diag
   * writes never queue behind it and shutdown can end the read by closing it.
   */
  readRedis: Pick<Redis, 'xreadgroup'>;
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
  /** Pause after a failed read or group creation; injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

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

async function runJob(deps: ManualQueueDeps, entryId: string, fields: string[]): Promise<void> {
  const job = parseJob(fields);
  if (!job) {
    deps.log.warn({ entryId }, 'malformed bansync:manual job; acked without a sync');
    return;
  }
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
 * Runs one job and acknowledges it whatever the outcome: a failed manual sync
 * is recorded on the source like any other, and the scheduled tick retries
 * the source, so redelivering the job would add nothing.
 */
async function handleEntry(deps: ManualQueueDeps, entryId: string, fields: string[]) {
  try {
    await runJob(deps, entryId, fields);
  } catch (err) {
    deps.log.error({ err: (err as Error).message, entryId }, 'manual ban-sync failed');
  }
  await deps.redis.xack(MANUAL_STREAM, MANUAL_GROUP, entryId);
}

/**
 * Reclaims jobs left pending by a consumer that stopped before acking them
 * and runs each one. A job whose XACK fails is logged and left pending, so it
 * never stops the jobs after it.
 *
 * @returns false when the group no longer exists and must be re-created.
 */
async function reclaimStaleJobs(deps: ManualQueueDeps): Promise<boolean> {
  let claimed: [string, [string, string[]][], string[]];
  try {
    claimed = (await deps.redis.xautoclaim(
      MANUAL_STREAM,
      MANUAL_GROUP,
      deps.consumer,
      RECLAIM_MIN_IDLE_MS,
      '0-0',
      'COUNT',
      RECLAIM_BATCH_SIZE,
    )) as [string, [string, string[]][], string[]];
  } catch (err) {
    const message = (err as Error).message;
    if (message.includes('NOGROUP')) return false;
    deps.log.warn({ err: message }, 'manual-queue xautoclaim failed');
    return true;
  }
  for (const [entryId, fields] of claimed?.[1] ?? []) {
    try {
      await handleEntry(deps, entryId, fields);
    } catch (err) {
      deps.log.error(
        { err: (err as Error).message, entryId },
        'reclaimed manual ban-sync job could not be acknowledged; left pending',
      );
    }
  }
  return true;
}

/**
 * Consumes manual sync jobs from {@link MANUAL_STREAM} until `shouldStop`.
 *
 * The group is created at the start of the stream (`0`), so jobs the API
 * queued before the worker first created it are still run; replaying one is
 * harmless because a job already satisfied by a later sync is acked without
 * syncing again. Each iteration first reclaims jobs a dead consumer left
 * pending (`reclaimStaleJobs`), then reads new ones.
 *
 * Nothing inside it rejects the loop (#1292): group creation is retried until
 * it succeeds (and redone after a `NOGROUP` error), a failing read is retried
 * after a pause, and a job whose sync or XACK fails is logged while the loop
 * moves on to the next one.
 */
export async function runManualQueueLoop(deps: ManualQueueDeps): Promise<void> {
  const sleep = deps.sleep ?? defaultSleep;
  let groupReady = false;

  while (!deps.shouldStop()) {
    if (!groupReady) {
      try {
        await deps.redis
          .xgroup('CREATE', MANUAL_STREAM, MANUAL_GROUP, '0', 'MKSTREAM')
          .catch((err: Error) => {
            if (!String(err.message).includes('BUSYGROUP')) throw err;
          });
        groupReady = true;
      } catch (err) {
        deps.log.error({ err: (err as Error).message }, 'manual-queue group creation failed');
        await sleep(1000);
        continue;
      }
    }

    if (!(await reclaimStaleJobs(deps))) {
      groupReady = false;
      continue;
    }

    let result: [string, [string, string[]][]][] | null;
    try {
      result = (await deps.readRedis.xreadgroup(
        'GROUP',
        MANUAL_GROUP,
        deps.consumer,
        'BLOCK',
        deps.blockMs,
        'STREAMS',
        MANUAL_STREAM,
        '>',
      )) as [string, [string, string[]][]][] | null;
    } catch (err) {
      // Shutdown closed the connection under the blocked read.
      if (deps.shouldStop()) return;
      const message = (err as Error).message;
      deps.log.warn({ err: message }, 'manual-queue xreadgroup failed');
      if (message.includes('NOGROUP')) groupReady = false;
      await sleep(1000);
      continue;
    }

    for (const [, entries] of result ?? []) {
      for (const [entryId, fields] of entries) {
        try {
          await handleEntry(deps, entryId, fields);
        } catch (err) {
          deps.log.error(
            { err: (err as Error).message, entryId },
            'manual ban-sync job could not be acknowledged; left pending',
          );
        }
      }
    }
  }
}
