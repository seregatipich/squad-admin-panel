import { createWorkerLog, integerEnv, runWorker } from '@squad/worker-kit';
import { createMediaPublisherDeps } from './deps.js';
import { runMediaPublisherTick } from './tick.js';

const log = createWorkerLog('media-publisher');

/**
 * Reads the numeric settings, exiting on a malformed value: a typo would otherwise become NaN and
 * spin the tick loop (`setInterval(fn, NaN)` fires every millisecond) or break the claim query.
 *
 * - `MEDIA_PUBLISHER_INTERVAL_MS`: poll interval of the publication queue. A minute is
 *   deliberate: publishing is a showcase side-channel, uploads take far longer than the
 *   interval, and both destinations meter their APIs.
 * - `MEDIA_PUBLISHER_BATCH_SIZE`: publications handled per tick, bounded so one large upload
 *   cannot stall the loop indefinitely.
 */
function readNumericSettings(): { tickIntervalMs: number; batchSize: number } {
  try {
    return {
      tickIntervalMs: integerEnv('MEDIA_PUBLISHER_INTERVAL_MS', 60_000, {
        min: 1_000,
        max: 3_600_000,
      }),
      batchSize: integerEnv('MEDIA_PUBLISHER_BATCH_SIZE', 3, { min: 1, max: 50 }),
    };
  } catch (err) {
    log.fatal((err as Error).message);
    return process.exit(1);
  }
}

const { tickIntervalMs: TICK_INTERVAL_MS, batchSize: BATCH_SIZE } = readNumericSettings();

runWorker({
  name: 'media-publisher',
  log,
  entrypoint: import.meta.url,
  postgres: { drizzle: true },
  setup: ({ db, diag }) => {
    const runtimeDeps = createMediaPublisherDeps(db, {
      mediaBaseDir: process.env.MEDIA_STORAGE_DIR ?? './media',
      env: {
        YOUTUBE_CLIENT_ID: process.env.YOUTUBE_CLIENT_ID,
        YOUTUBE_CLIENT_SECRET: process.env.YOUTUBE_CLIENT_SECRET,
        YOUTUBE_REFRESH_TOKEN: process.env.YOUTUBE_REFRESH_TOKEN,
        TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
        TELEGRAM_CHAT_ID: process.env.TELEGRAM_CHAT_ID,
      },
    });
    return {
      startedPayload: {
        pid: process.pid,
        // Presence only — a credential value must never reach a log or diag event.
        youtube_configured: Boolean(runtimeDeps.publishers.youtube),
        telegram_configured: Boolean(runtimeDeps.publishers.telegram),
      },
      ticks: [
        {
          intervalMs: TICK_INTERVAL_MS,
          // Uploads are known to run longer than the poll interval, so an interval
          // can fire while the previous pass is still running. Each overlapping pass
          // would claim its own `BATCH_SIZE` more rows and hold its own in-memory
          // reads (`youtube.ts`'s `readMedia`, up to 2 GiB), risking unbounded
          // concurrent memory use under a slow destination (#63 finding 943).
          overlap: { warn: 'media-publisher tick skipped: previous tick still in flight' },
          failureMessage: 'media-publisher tick failed',
          firstRunFailure: 'log',
          run: async () => {
            const result = await runMediaPublisherTick({
              ...runtimeDeps,
              diag,
              batchSize: BATCH_SIZE,
            });
            if (result.claimed > 0) log.info(result, 'media-publisher tick');
          },
        },
      ],
    };
  },
});
