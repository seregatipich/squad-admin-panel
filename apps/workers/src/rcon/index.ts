import { ChatFlagDetector, PlayerIdCache } from '@squad/chat-ingest';
import {
  decryptString,
  deserializeBlob,
  parseRconRefreshHint,
  RCON_REFRESH_CHANNEL,
  resolveRconHost,
  tickStaleAfterMs,
} from '@squad/shared-config';
import {
  type HostCidr,
  parsePrivateHostAllowlist,
  RCON_PAUSE_CHANNEL,
  type RconPause,
} from '@squad/shared-types';
import { integerEnv, requiredEnv, runWorker } from '@squad/worker-kit';
import { RedisJournalWriter } from './journal.js';
import { runJournalFlush } from './journal-flush.js';
import { listLiveRconServers } from './live-servers.js';
import { readRconPauses } from './pauses.js';
import { JournalReconciler, parseAllowedSummaries } from './reconcile.js';
import { RconSupervisor, type Target } from './supervisor.js';

/** Cadence of the target reconcile pass. */
const RECONCILE_INTERVAL_MS = 15_000;

/** Cadence of the check of the game's admin-command log against the command journal. */
const JOURNAL_RECONCILE_INTERVAL_MS = 60_000;

/**
 * Longest silence of a connected server's polling loop before it counts as
 * stuck: three full-poll intervals plus the default iteration allowance (a poll
 * that waits on the database is slow, not stuck). Roster and info refreshes run
 * far more often, so a healthy loop never gets near it.
 */
const POLL_STALE_AFTER_MS = tickStaleAfterMs(30_000);

/**
 * `worker-rcon`: keeps one RCON supervisor per live server. The heartbeat stops (so the key ages
 * out and `worker.heartbeat_lost` fires) when the reconcile pass is stuck or when every connected
 * server's polling loop is. A server that is down is not a stall; see `RconSupervisor.isPolling`.
 */
runWorker({
  name: 'rcon',
  entrypoint: import.meta.url,
  postgres: { service: true },
  // The hint subscriber duplicates this client; the timeout stays above any blocking read.
  redis: { commandTimeoutMs: 15_000, logSource: 'rcon' },
  lifecycleDiag: false,
  shutdownWatchdogMs: 3_000,
  setup: ({ log, db, redis, diag }) => {
    const key = Buffer.from(requiredEnv('APP_ENCRYPTION_KEY', log), 'base64');
    if (key.byteLength !== 32) {
      log.fatal('APP_ENCRYPTION_KEY must decode to 32 bytes');
      process.exit(1);
    }
    let privateHostAllowlist: HostCidr[] | null;
    try {
      privateHostAllowlist = parsePrivateHostAllowlist(process.env.EXTERNAL_HOST_PRIVATE_ALLOWLIST);
    } catch (err) {
      log.fatal({ err: (err as Error).message }, 'EXTERNAL_HOST_PRIVATE_ALLOWLIST is invalid');
      process.exit(1);
    }

    // RCON_COMMAND_JOURNAL=off is the kill switch of the command journal (#185): no writer, no flusher.
    const journalEnabled = process.env.RCON_COMMAND_JOURNAL?.trim().toLowerCase() !== 'off';
    const journal = journalEnabled ? new RedisJournalWriter(redis, log) : undefined;
    // The flusher's XREADGROUP blocks, so it gets a connection of its own.
    const journalRedis = journalEnabled ? redis.duplicate() : null;
    journalRedis?.on('error', (err: Error) =>
      log.warn({ err: err.message }, 'journal flush redis error'),
    );

    let allowedSummaries: RegExp[];
    try {
      allowedSummaries = parseAllowedSummaries(process.env.RCON_RECONCILE_ALLOWED_SUMMARIES);
    } catch (err) {
      log.fatal({ err: (err as Error).message }, 'RCON_RECONCILE_ALLOWED_SUMMARIES is invalid');
      process.exit(1);
    }
    const journalReconciler = journalEnabled
      ? new JournalReconciler({ db, diag, allowedSummaries })
      : null;

    const supervisor = new RconSupervisor({
      db,
      redis,
      log,
      diag,
      journal,
      chatFlagDetector: new ChatFlagDetector(db, undefined, (ruleId, reason) =>
        log.warn({ ruleId, reason }, 'chat flag rule skipped: invalid row'),
      ),
      playerIds: new PlayerIdCache(),
      rosterIntervalMs: integerEnv('RCON_ROSTER_INTERVAL_MS', undefined, { min: 1 }),
      infoIntervalMs: integerEnv('RCON_INFO_INTERVAL_MS', undefined, { min: 1 }),
    });

    // Refresh hints (log-ingest saw a join, a leave, a new match) get their own
    // connection: a subscribed ioredis client cannot issue regular commands.
    const hints = redis.duplicate();
    hints.on('error', (err: Error) => log.warn({ err: err.message }, 'hint subscriber error'));
    hints.on('message', (channel: string, raw: string) => {
      if (channel === RCON_PAUSE_CHANNEL) {
        // The raw message is a server id; the key stays the authority, so a forged or stale message
        // cannot pause anything.
        void readPauses([raw]).then((pauses) => supervisor.setPause(raw, pauses.get(raw) ?? null));
        return;
      }
      if (channel !== RCON_REFRESH_CHANNEL) return;
      const hint = parseRconRefreshHint(raw);
      if (!hint) return;
      supervisor.hint(hint.server_id, hint.scopes, hint.reason);
    });

    /**
     * Reads the operator pauses (#194) of the given servers in one round trip. A Redis fault reads
     * as "no pause" for this pass: monitoring resumes rather than staying off on a guess, and the
     * next pass (15 s) reads again.
     */
    async function readPauses(serverIds: string[]): Promise<Map<string, RconPause>> {
      try {
        return await readRconPauses(redis, serverIds);
      } catch (err) {
        log.warn({ err: (err as Error).message }, 'reading the pause keys failed');
        return new Map();
      }
    }

    /** Rebuilds the supervisors' targets from the live servers and their decrypted RCON passwords. */
    async function reconcile(): Promise<void> {
      const rows = await listLiveRconServers(db);
      const pauses = await readPauses(rows.map((row) => row.serverId));
      const targets: Target[] = [];
      for (const row of rows) {
        try {
          targets.push({
            serverId: row.serverId,
            host: resolveRconHost(row.host),
            port: row.port,
            queryPort: row.queryPort,
            tickrate: row.tickrate ?? undefined,
            seedLiveAt: row.seedLiveAt ?? undefined,
            seedHysteresis: row.seedHysteresis ?? undefined,
            password: decryptString(key, deserializeBlob(Buffer.from(row.blob))),
            refuseRestrictedAddresses: row.runtime === 'external',
            privateHostAllowlist,
            pause: pauses.get(row.serverId) ?? null,
          });
        } catch (err) {
          log.error(
            { err: (err as Error).message, serverId: row.serverId },
            'rcon credentials decrypt failed',
          );
        }
      }
      await supervisor.reconcile(targets);
    }

    return {
      heartbeatStatus: () =>
        `targets=${supervisor.size()} stalled=${supervisor.stalledServers(POLL_STALE_AFTER_MS)}`,
      healthy: () => supervisor.isPolling(POLL_STALE_AFTER_MS),
      beforeFirstTick: async () => {
        await hints.subscribe(RCON_REFRESH_CHANNEL).then(
          () => undefined,
          // Hints only speed things up; the poll timers still keep the panel fresh.
          (err: Error) => log.warn({ err: err.message }, 'rcon refresh hint subscribe failed'),
        );
        await hints.subscribe(RCON_PAUSE_CHANNEL).then(
          () => undefined,
          // Without it a pause or resume applies at the next reconcile pass, within 15 s.
          (err: Error) => log.warn({ err: err.message }, 'rcon pause subscribe failed'),
        );
      },
      // Passes never overlap: supervisors are stopped and replaced during a pass, so a second one
      // must not start while the first is still waiting on that.
      ticks: [
        { intervalMs: RECONCILE_INTERVAL_MS, run: reconcile, failureMessage: 'reconcile failed' },
        ...(journalReconciler
          ? [
              {
                intervalMs: JOURNAL_RECONCILE_INTERVAL_MS,
                run: async () => {
                  await journalReconciler.run();
                },
                failureMessage: 'journal reconciliation failed',
              },
            ]
          : []),
      ],
      loops: journalRedis
        ? [
            {
              name: 'journal-flush',
              run: ({ shouldStop }) =>
                runJournalFlush({
                  redis: journalRedis,
                  db,
                  log,
                  consumer: `worker-rcon-${process.pid}`,
                  shouldStop,
                }),
              // Closing the connection ends the blocked read at once.
              stop: () => {
                journalRedis.disconnect();
              },
            },
          ]
        : [],
      cleanup: async () => {
        await supervisor.stop().catch(() => undefined);
        await hints.quit().catch(() => undefined);
      },
    };
  },
});
