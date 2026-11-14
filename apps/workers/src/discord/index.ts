import { setTimeout as sleep } from 'node:timers/promises';
import {
  createDiscordRedactingStream,
  loadEncryptionKey,
  readSecretEnv,
  tickStaleAfterMs,
} from '@squad/shared-config';
import { DEFAULT_RECLAIM_MIN_IDLE_MS, type LoopJob, runWorker } from '@squad/worker-kit';
import type Redis from 'ioredis';
import pino from 'pino';
import { runNotifyLoop } from './consume.js';
import { positiveIntEnv } from './env.js';
import { runRoleSyncLoop } from './role-sync-consume.js';
import type { DeliveryResult, SenderDeps } from './sender.js';
import { DEFAULT_STATUS_CHANNEL_TICK_MS, runStatusChannelLoop } from './status-channel-loop.js';

/** DISCORD-5 (#152): how often the role-sync drift repair runs, in ms. */
const DEFAULT_ROLE_SYNC_RECONCILE_MS = 3_600_000;

/** Pause between iterations of a consumer loop: the longest blocking read (`DEFAULT_BLOCK_MS`). */
const CONSUMER_ITERATION_MS = 1_000;

const log = pino(
  { level: process.env.LOG_LEVEL ?? 'info', base: { service: 'worker-discord' } },
  createDiscordRedactingStream(process.stdout),
);

/**
 * discord worker. Two independent loops share one process:
 *
 * - **notify** (DISCORD-2) — consumes the shared events stream (EVT-1) and
 *   delivers matching envelopes to enabled `discord_webhooks` as rendered
 *   embeds; see `mapping.ts`/`sender.ts`/`consume.ts`.
 * - **role sync** (DISCORD-5) — consumes `discord:role-sync` requests and
 *   drives every linked player's Discord guild roles from `players.role_id`
 *   through `discord_role_mappings`, plus an hourly reconcile that repairs
 *   drift in both directions; see `role-sync.ts`/`role-sync-consume.ts`.
 * - **status channel** (DISCORD-6) — renames each server's configured Discord
 *   channel to a live summary of map/online/queue/admins and registers the
 *   read-only slash commands; see `status-channel.ts`/`status-channel-loop.ts`.
 *   The slash-command *invocations* land on the API
 *   (`apps/api/src/routes/discord-interactions.ts`), not here.
 *
 * The notify and role-sync loops each block in `XREADGROUP … BLOCK` and so
 * each get their own `redis.duplicate()` connection; the heartbeat and the
 * status-channel loop share the main one and never queue behind a blocked
 * read. The runner exits the process with code 1 when any loop settles before
 * shutdown (a dead loop behind a live heartbeat would look healthy forever,
 * while an exit lets compose restart the worker) and stops the heartbeat while
 * a consumer loop completes no iteration: a blocking read that returns empty
 * (idle stream) counts, a loop stuck in a delivery or a Redis call does not.
 * The window includes the default iteration allowance because an iteration of
 * the role-sync loop runs the hourly full reconcile, which is rate limited.
 *
 * `DATABASE_URL` and `APP_ENCRYPTION_KEY` are required to actually decrypt
 * webhook URLs and deliver anything; without either, the worker stays idle
 * (heartbeat only, no loops to gate it) rather than crash-looping — this keeps
 * the existing `contract.test.ts` (which only sets `REDIS_URL`) green.
 */
runWorker({
  name: 'discord',
  log,
  entrypoint: import.meta.url,
  postgres: { service: true, optional: true },
  // The loop connections duplicate this client and block for up to a second.
  redis: { optional: true, commandTimeoutMs: 15_000 },
  lifecycleDiag: false,
  setup: ({ db, redis }) => {
    const encryptionKeyRaw = readSecretEnv('APP_ENCRYPTION_KEY');
    if (!redis || !db || !encryptionKeyRaw) {
      log.info(
        'worker-discord idle — DATABASE_URL/APP_ENCRYPTION_KEY unset, notify, role-sync and status-channel loops disabled',
      );
      return { ticks: [] };
    }
    let encryptionKey: Buffer;
    try {
      encryptionKey = loadEncryptionKey(encryptionKeyRaw);
    } catch (err) {
      log.fatal({ err: (err as Error).message }, 'invalid APP_ENCRYPTION_KEY');
      process.exit(1);
    }

    const counters: DeliveryResult = { sent: 0, failed: 0, unconfirmed: 0, rateLimited: 0 };
    const stopSignal = new AbortController();
    const loopConnections: Redis[] = [];

    /** Abortable wait: shutdown ends it at once instead of waiting out a retry delay. */
    const interruptibleSleep = (ms: number): Promise<void> =>
      sleep(ms, undefined, { signal: stopSignal.signal }).catch(() => undefined);

    /** A dedicated connection for one blocking consumer loop, closed on shutdown. */
    const loopConnection = (name: string): Redis => {
      const connection = redis.duplicate();
      connection.on('error', (err: Error) =>
        log.warn({ err: err.message, loop: name }, 'redis error (will retry)'),
      );
      loopConnections.push(connection);
      return connection;
    };

    const loop = (job: Omit<LoopJob, 'stop'>): LoopJob => ({
      ...job,
      stop: () => stopSignal.abort(),
    });

    const deps: SenderDeps = {
      db,
      encryptionKey,
      fetchImpl: fetch,
      sleep: interruptibleSleep,
      log,
      // Reuses the API's existing PANEL_PUBLIC_URL (apps/api/src/config.ts) rather
      // than introducing a second panel-base-URL env var.
      panelBaseUrl: process.env.PANEL_PUBLIC_URL ?? null,
    };

    log.info('worker-discord started — notify, role-sync and status-channel loops active');
    const reclaimMinIdleMs = positiveIntEnv(
      'DISCORD_NOTIFY_RECLAIM_MIN_IDLE_MS',
      DEFAULT_RECLAIM_MIN_IDLE_MS,
    );
    // DISCORD-5 (#152): the role-sync loop shares this worker's DB/Redis/key
    // rather than getting its own service — it needs the same bot credentials
    // and the same encryption key, and adding a container buys nothing.
    // `loadDiscordBotContext` gates it: until an operator stores a guild id and
    // a bot token it consumes requests and does nothing.
    const reconcileIntervalMs = positiveIntEnv(
      'DISCORD_ROLE_SYNC_RECONCILE_MS',
      DEFAULT_ROLE_SYNC_RECONCILE_MS,
    );
    // DISCORD-6 (#153): the status-channel tick and the one-off slash-command
    // registration ride in this same process for the same reason as the role
    // sync — one bot token, one set of credentials, no extra container.
    const statusChannelTickMs = process.env.DISCORD_STATUS_CHANNEL_MS
      ? Number(process.env.DISCORD_STATUS_CHANNEL_MS)
      : DEFAULT_STATUS_CHANNEL_TICK_MS;

    return {
      ticks: [],
      heartbeatStatus: () =>
        `sent=${counters.sent} failed=${counters.failed} rateLimited=${counters.rateLimited}`,
      loops: [
        loop({
          name: 'notify',
          staleAfterMs: tickStaleAfterMs(CONSUMER_ITERATION_MS),
          run: ({ shouldStop, markProgress }) =>
            runNotifyLoop({
              ...deps,
              redis: loopConnection('notify'),
              reclaimMinIdleMs,
              shouldStop,
              onIteration: markProgress,
              onDelivery: (result) => {
                counters.sent += result.sent;
                counters.failed += result.failed;
                counters.unconfirmed += result.unconfirmed;
                counters.rateLimited += result.rateLimited;
              },
            }),
        }),
        loop({
          name: 'role-sync',
          staleAfterMs: tickStaleAfterMs(CONSUMER_ITERATION_MS),
          run: ({ shouldStop, markProgress }) =>
            runRoleSyncLoop({
              redis: loopConnection('role-sync'),
              db,
              encryptionKey,
              fetchImpl: fetch,
              sleep: interruptibleSleep,
              log,
              shouldStop,
              reconcileIntervalMs,
              onIteration: markProgress,
            }),
        }),
        // Its ten-minute tick is far above a consumer iteration, so it stays out of the heartbeat gate.
        loop({
          name: 'status-channel',
          run: ({ shouldStop }) =>
            runStatusChannelLoop({
              db,
              redis,
              encryptionKey,
              fetchImpl: fetch,
              // The tick interval is ten minutes; without an abortable wait a SIGTERM
              // arriving just after a tick would hold shutdown open for that long.
              sleep: interruptibleSleep,
              log,
              shouldStop,
              tickIntervalMs: statusChannelTickMs,
              applicationId: process.env.DISCORD_APPLICATION_ID ?? null,
            }),
        }),
      ],
      cleanup: async () => {
        await Promise.all(
          loopConnections.map((connection) => connection.quit().catch(() => undefined)),
        );
      },
    };
  },
});
