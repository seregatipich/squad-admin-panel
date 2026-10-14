import type { DatabaseClient } from '@squad/db';
import * as schema from '@squad/db/schema';
import { tickStaleAfterMs } from '@squad/shared-config';
import { requiredEnv, runWorker } from '@squad/worker-kit';
import { eq } from 'drizzle-orm';
import { positiveIntEnv } from './env.js';
import { runManualQueueLoop } from './manual-queue.js';
import { createSyncSourceDeps, syncSource } from './sync-source.js';
import type { DueSource } from './tick.js';
import { type BackoffMap, createTickDeps, runBanSyncTick } from './tick.js';

const TICK_INTERVAL_MS = positiveIntEnv('BAN_SYNC_INTERVAL_MS', 60_000);
const MANUAL_BLOCK_MS = 5_000;

async function loadSourceById(db: DatabaseClient, sourceId: string): Promise<DueSource | null> {
  const rows = await db
    .select()
    .from(schema.externalBanSources)
    .where(eq(schema.externalBanSources.id, sourceId))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    format: row.format,
    authHeaderEncrypted: row.authHeaderEncrypted,
    parserConfig: row.parserConfig,
    consecutiveFailures: row.consecutiveFailures,
    lastSyncAt: row.lastSyncAt,
    pollIntervalMinutes: row.pollIntervalMinutes,
  };
}

runWorker({
  name: 'ban-sync',
  entrypoint: import.meta.url,
  postgres: { drizzle: true },
  // The manual-queue connection is a duplicate of this client and blocks for up to
  // MANUAL_BLOCK_MS, so the command timeout has to stay above that.
  redis: { commandTimeoutMs: 15_000 },
  setup: ({ log, db, redis, diag }) => {
    const encryptionKey = requiredEnv('APP_ENCRYPTION_KEY', log);
    // The manual-queue read holds its connection for up to MANUAL_BLOCK_MS, so it gets one of its
    // own: heartbeat and diag writes never queue behind it, and shutdown can end the read by
    // closing that connection instead of waiting the block out.
    const manualRedis = redis.duplicate();
    manualRedis.on('error', (err: Error) =>
      log.warn({ err: err.message }, 'manual-queue redis error (will retry)'),
    );

    const syncSourceDeps = createSyncSourceDeps(db, redis, diag, encryptionKey, log);
    const backoff: BackoffMap = new Map();
    // Shared by the scheduled tick and the manual queue so one source is never
    // synced twice at once (#853).
    const inFlight = new Set<string>();
    let stopped = false;
    const tickDeps = createTickDeps(db, syncSourceDeps, backoff, inFlight, () => stopped);

    return {
      ticks: [
        {
          intervalMs: TICK_INTERVAL_MS,
          // The tick stops between sources once `stopped` is set; the runner waits for the source in
          // progress, so its merge is not cut off by closing the database.
          run: async () => {
            try {
              log.info(await runBanSyncTick(tickDeps), 'ban-sync tick');
            } catch (err) {
              log.error({ err: (err as Error).message }, 'ban-sync tick failed');
            }
          },
          failureMessage: 'ban-sync tick failed',
          overlap: { warn: 'previous ban-sync tick still running; this tick skipped' },
        },
      ],
      loops: [
        {
          name: 'manual-queue',
          run: ({ shouldStop, markProgress }) =>
            runManualQueueLoop({
              redis: manualRedis,
              consumer: `ban-sync-${process.pid}`,
              blockMs: MANUAL_BLOCK_MS,
              loadSource: (sourceId) => loadSourceById(db, sourceId),
              syncOne: (source) => syncSource(syncSourceDeps, source),
              inFlight,
              onSynced: (source, report) => {
                if (report.ok) backoff.delete(source.id);
              },
              log,
              shouldStop,
              onIteration: markProgress,
            }),
          // A manual sync of a large feed runs inside an iteration.
          staleAfterMs: tickStaleAfterMs(MANUAL_BLOCK_MS),
          // Closing the connection ends the blocked read at once. Only a job Redis hands to that
          // read in the same instant is affected: it stays pending under this consumer, exactly
          // as when the process is killed mid-read.
          stop: () => {
            stopped = true;
            manualRedis.disconnect();
          },
        },
      ],
    };
  },
});
