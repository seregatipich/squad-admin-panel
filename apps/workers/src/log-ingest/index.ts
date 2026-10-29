import { BridgeClient } from '@squad/bridge-client';
import { ChatFlagDetector, handleChat, PlayerIdCache } from '@squad/chat-ingest';
import {
  containerLogCursors,
  createMmdbLookup,
  serverLogSources,
  serverSettings,
  servers,
} from '@squad/db';
import {
  BRIDGE_SOCKET_DISABLED,
  decryptString,
  deserializeBlob,
  loadEncryptionKey,
  resolveBridgeSocket,
  tickStaleAfterMs,
} from '@squad/shared-config';
import { runWorker, type WorkerContext, type WorkerPlan } from '@squad/worker-kit';
import { and, eq, isNull } from 'drizzle-orm';
import type Redis from 'ioredis';
import { sinkDepsFromEnv } from './alerts/sink.js';
import { AlertRuleCache, handleAlertEvent } from './alerts/store.js';
import { runAlertStreamConsumer } from './alerts/stream.js';
import { handleAutomationChat } from './automation/chat.js';
import { BannedIpRuleCache } from './banip/rules-cache.js';
import { BannedNameRuleCache } from './banname/rules-cache.js';
import { claimChatLine } from './chat/dedupe.js';
import { runRconChatConsumer } from './chat/rcon-chat.js';
import { CombatBatcher, flushCombatLines } from './combat/batcher.js';
import { summarizeDrops } from './combat/drop-summary.js';
import { CombatLookups } from './combat/lookups.js';
import { enforceOnNewEvent } from './connect-enforcement.js';
import { dropCutoverServers } from './cutover.js';
import { persistIsNewEvent } from './event-store.js';
import { ExternalBanCache } from './external-ban/cache.js';
import { GeoIpProvider } from './geoip/provider.js';
import { startLogSourceStatus } from './log-source-status.js';
import { TailManager, type TailWanted } from './manager.js';
import {
  closeLogLostMatches,
  LogFeedMonitor,
  parseLogSilenceMs,
  scheduleLogLostSweep,
} from './match/log-lost.js';
import { DEFAULT_SEED_ONLINE_THRESHOLD, handleMatchCommand } from './match/store.js';
import { handleMatchClose } from './match-roster/store.js';
import { LogIngestor } from './parser/ingest.js';
import { handlePlayerConnected } from './player-identity/store.js';
import { publish } from './publish.js';
import { publishRconRefreshHint } from './rcon-hint.js';
import { scheduleLogRetentionSweep } from './retention.js';
import { tailSshLog } from './ssh-tail.js';
import { tailContainerLogs } from './tail.js';
import { listContainerTailTargets } from './tail-targets.js';
import { WorkTracker } from './work-tracker.js';

/** How often the GeoIP refresh is re-evaluated; the database itself is only re-downloaded weekly. */
const GEOIP_REFRESH_CHECK_MS = 60 * 60 * 1000;

/** Cadence of the tail reconcile pass. */
const RECONCILE_INTERVAL_MS = 15_000;

/** Pause between iterations of a stream consumer loop: the longest blocking read (`DEFAULT_BLOCK_MS`). */
const CONSUMER_ITERATION_MS = 1_000;

/** How often the latest container log cursor of a tail is written while lines flow. */
const CURSOR_FLUSH_INTERVAL_MS = 5_000;

/** Longest shutdown waits for queued match/combat work; the container grace period is 30 s. */
const SHUTDOWN_DRAIN_MS = 10_000;

function setup({
  log,
  db,
  redis,
  diag,
}: WorkerContext<{ service: true }, { commandTimeoutMs: number }>): WorkerPlan {
  const socketPath = resolveBridgeSocket(process.env.BRIDGE_SOCKET, process.env.NODE_ENV);
  if (socketPath === BRIDGE_SOCKET_DISABLED) {
    log.warn('host bridge disabled: BRIDGE_SOCKET is unset outside production');
  }
  const openBridge = () =>
    new BridgeClient({
      socketPath,
      onLog: (m, meta, level) => log[level ?? 'info']({ ...meta }, m),
    });
  const bridge = openBridge();

  // SSH log sources carry a private key encrypted with APP_ENCRYPTION_KEY.
  // Without the key the worker still tails every panel-hosted container; the
  // external rows are skipped with one warning instead of a crash loop.
  let encryptionKey: Buffer | null = null;
  if (process.env.APP_ENCRYPTION_KEY) {
    encryptionKey = loadEncryptionKey(process.env.APP_ENCRYPTION_KEY);
  } else {
    log.warn('APP_ENCRYPTION_KEY is not set — SSH log sources of external servers are disabled');
  }
  // GeoIP (#64 finding 1341): country/city for recorded connect IPs. The
  // database is downloaded here, the one worker that has the encryption key
  // and records the IPs, into a volume-backed directory; nothing happens until
  // an operator enables GeoIP and stores MaxMind credentials in the panel.
  const geoIp = new GeoIpProvider({
    db,
    encryptionKey,
    dataDir: process.env.GEOIP_DATA_DIR ?? '/var/lib/panel-geoip',
    onError: (message, meta) => log.warn(meta, message),
  });
  const refreshGeoIp = () =>
    geoIp.refreshIfDue().then((refreshed) => {
      if (refreshed) log.info('geoip database refreshed');
    });
  void refreshGeoIp();
  const geoIpRefreshTimer = setInterval(() => void refreshGeoIp(), GEOIP_REFRESH_CHECK_MS);
  const stopLogRetentionSweep = scheduleLogRetentionSweep({
    bridge,
    diag,
    log,
    // LOG-3 (#51): the servers whose expiring rotated logs must be archived
    // into the restic backup staging tree before the sweep deletes them.
    listArchiveServerIds: async () => {
      const rows = await db
        .select({ id: serverSettings.serverId })
        .from(serverSettings)
        .innerJoin(servers, eq(serverSettings.serverId, servers.id))
        .where(and(eq(serverSettings.archiveLogsToBackup, true), isNull(servers.deletedAt)));
      return rows.map((r) => r.id);
    },
  });

  // Optional GeoLite2 City database (bind-mounted by the operator, see
  // docs/components/db/data-model.md#geoip_settings). Without it connect IPs
  // are stored with NULL geo fields, as before.
  let geoLookup: Awaited<ReturnType<typeof createMmdbLookup>> = null;

  const seedThreshold =
    Number(process.env.MATCH_SEED_ONLINE_THRESHOLD) || DEFAULT_SEED_ONLINE_THRESHOLD;

  const chatFlagDetector = new ChatFlagDetector(db, undefined, (ruleId, reason) =>
    log.warn({ ruleId, reason }, 'chat flag rule skipped: invalid row'),
  );
  // Shared by chat archiving and the combat lookups so a player id is resolved once.
  const playerIds = new PlayerIdCache();
  // Rosters, player ids and open matches reused across combat lines (and shared
  // with chat for ids), so a damage line does not repeat the same lookups.
  const combatLookups = new CombatLookups({ playerIds });
  // A round whose log feed died is never closed by a later round (#186): close it as `log_lost`
  // once the server's log feed has been silent for MATCH_LOG_SILENCE_HOURS. Every tail reports the
  // lines it delivers to `logFeed`, so a quiet server whose log still flows keeps its round.
  const logSilenceMs = parseLogSilenceMs(process.env.MATCH_LOG_SILENCE_HOURS);
  const logFeed = new LogFeedMonitor();
  const stopLogLostSweep = scheduleLogLostSweep({
    sweep: () => closeLogLostMatches(db, { silenceMs: logSilenceMs, feed: logFeed }),
    log,
    onClosed: (closed) => {
      for (const { serverId } of closed) combatLookups.invalidateMatch(serverId);
    },
  });
  const bannedNameCache = new BannedNameRuleCache(
    db,
    undefined,
    {
      onRegexTimeout: (ruleId) =>
        log.warn(
          { ruleId },
          'banned-name regex rule exceeded its time budget; treated as no match',
        ),
    },
    (ruleId, reason) => log.warn({ ruleId, reason }, 'banned-name rule skipped: invalid row'),
  );
  const bannedIpCache = new BannedIpRuleCache(db, undefined, (ruleId) =>
    log.warn({ ruleId }, 'banned-ip rule skipped: pattern does not parse'),
  );
  const externalBanCache = new ExternalBanCache(db, redis);
  const alertRuleCache = new AlertRuleCache(db, {
    onInvalidRule: (ruleId, reason) =>
      log.warn({ ruleId, reason }, 'alert rule skipped: invalid config'),
  });
  const alertSink = sinkDepsFromEnv();
  // Match/combat work runs behind each tail's queues; shutdown
  // waits for it so it does not meet a closed Redis connection.
  const inFlightWork = new WorkTracker();
  const enforcement = {
    db,
    redis,
    log,
    bannedNameCache,
    bannedIpCache,
    externalBanCache,
    track: <T>(work: Promise<T>) => inFlightWork.track(work),
  };

  const manager = new TailManager((wanted, onDead) => {
    const { serverId, beaconPort } = wanted;
    log.info({ serverId, beaconPort, source: wanted.source.kind }, 'attaching log tail');
    logFeed.attach(serverId);
    let matchChain: Promise<void> = Promise.resolve();
    // Combat/vehicle lines are by far the highest-volume kind on a busy
    // server: they are written in batches (one transaction per batch instead
    // of one per line) and the backlog is capped instead of growing without
    // bound (#63 finding 916). Drops are reported as one summary per window.
    const combatBatcher = new CombatBatcher({
      flush: (lines) =>
        flushCombatLines(lines, {
          db,
          redis,
          lookups: combatLookups,
          onLineError: (line, err) =>
            log.error(
              { err: (err as Error).message, kind: line.command.kind },
              'combat handling failed',
            ),
          onPublishError: (err) =>
            log.warn({ err: (err as Error).message, serverId }, 'combat live publish failed'),
        }),
      onDrop: summarizeDrops(({ dropped, queued }) =>
        log.warn({ serverId, dropped, queued }, 'combat backlog full, dropped events'),
      ),
      onFlushError: (err) =>
        log.error({ err: (err as Error).message, serverId }, 'combat batch flush failed'),
    });
    const ingestor = new LogIngestor({
      serverId,
      beaconPort,
      onParseError: (report) => {
        void diag.emit({
          component: 'worker-log-ingest',
          kind: 'parser_error',
          severity: 'warn',
          serverId,
          message: report.errorMessage,
          payload: {
            lineSample: report.lineSample,
            regex: report.regex,
            errorMessage: report.errorMessage,
          },
        });
      },
      onLineFamily: (report) => {
        void diag.emit({
          component: 'worker-log-ingest',
          kind: 'parser.line_family',
          severity: report.matched * 2 >= report.seen ? 'info' : 'warn',
          serverId,
          message: `${report.family}: ${report.matched} of ${report.seen} lines read${report.recovered ? ' (recovered)' : ''}`,
          payload: {
            family: report.family,
            seen: report.seen,
            matched: report.matched,
            ...(report.recovered ? { recovered: true } : {}),
          },
        });
      },
      onSquadFatal: (report) => {
        void diag.emit({
          component: 'worker-log-ingest',
          kind: 'squad.log.fatal',
          severity: 'fatal',
          serverId,
          message: report.message.slice(0, 200),
          payload: {
            ts: report.ts,
            file: report.file,
            line: report.line,
            raw: report.raw.slice(0, 500),
          },
        });
      },
      onMatch: (command) => {
        // The open match changes under the combat lines' cached lookup; drop it
        // before and after the match rows are written.
        combatLookups.invalidateMatch(serverId);
        matchChain = inFlightWork.track(
          matchChain
            .then(() =>
              handleMatchCommand(db, redis, command, {
                seedThreshold,
                onOpenConflict: (opened) =>
                  log.warn(
                    { serverId, startedAt: opened.startedAt },
                    'match open dropped: a round with the same start already exists',
                  ),
              }),
            )
            .then(async () => {
              await handleMatchClose(db, redis, command);
            })
            .finally(() => combatLookups.invalidateMatch(serverId))
            .catch((err) =>
              log.error(
                { err: (err as Error).message, kind: command.kind },
                'match assembly failed',
              ),
            ),
        );
      },
      onChat: (chat) => {
        handleChat(
          db,
          redis,
          {
            serverId,
            chat,
            onArchiveError: (err) =>
              log.warn({ err: err.message, serverId }, 'chat archive insert failed'),
            onPublishError: (err) =>
              log.warn({ err: err.message, serverId }, 'chat live publish failed'),
            onFlagError: (err) =>
              log.warn({ err: err.message, serverId }, 'chat flag detection failed'),
            onUnidentifiedSender: () =>
              log.warn({ serverId }, 'chat sender has no platform id; not archived'),
            playerIds,
          },
          chatFlagDetector,
        ).catch((err) => log.error({ err: (err as Error).message }, 'chat handling failed'));
        // AUTO-1 (#72): fire automation rules whose chat_keyword condition
        // matches this line (chat is not on the event stream the automation
        // worker reads, so it is evaluated here).
        // Squad builds that log chat also deliver it over RCON (see
        // chat/rcon-chat.ts); the claim keeps each line to one reaction.
        claimChatLine(redis, serverId, chat)
          .then((first) => {
            if (!first) return;
            handleAutomationChat(db, redis, { serverId, chat, log }).catch((err) =>
              log.error({ err: (err as Error).message }, 'automation chat handling failed'),
            );
          })
          .catch((err) => log.error({ err: (err as Error).message }, 'chat reaction claim failed'));
      },
      onCombat: (command) => {
        void inFlightWork.track(combatBatcher.add({ type: 'combat', command }));
      },
      onVehicle: (command) => {
        void inFlightWork.track(combatBatcher.add({ type: 'vehicle', command }));
      },
    });
    const onLine = (line: string) => {
      const events = ingestor.ingest(line);
      if (ingestor.lastLineAt) logFeed.recordLine(serverId, ingestor.lastLineAt);
      for (const e of events) {
        // Replayed lines (tail re-read after a restart or reconnect) persist
        // as `false`; enforcement is for new events only.
        const isNew = persistIsNewEvent(db, e, (err) =>
          log.error({ err: err.message, type: e.type }, 'event persist failed'),
        );
        publish(redis, e).catch((err) =>
          log.error({ err: (err as Error).message, type: e.type }, 'publish failed'),
        );
        publishRconRefreshHint(redis, e).catch((err) =>
          log.warn({ err: (err as Error).message, type: e.type }, 'rcon refresh hint failed'),
        );
        // AUTO-3 (#19): evaluate the operator's alert rules against the event.
        const alerts = handleAlertEvent(db, redis, alertRuleCache, e, alertSink).catch((err) =>
          log.error({ err: (err as Error).message, type: e.type }, 'alert evaluation failed'),
        );
        if (e.type === 'player.connected') {
          // The identity handler waits for the alert evaluation: it records
          // this connect's IP, after which `admin_login_new_ip` would see it
          // as already known. Then upsert the canonical identity (PLAYER-1,
          // #22) so the player row exists before the ban handlers below read
          // it — otherwise a first-time connector is invisible to
          // alt/external-ban enforcement until the next RCON poll.
          void inFlightWork.track(
            alerts
              .then(async () =>
                handlePlayerConnected(db, e, (await geoIp.getLookup()) ?? geoLookup),
              )
              .catch((err) =>
                log.error({ err: (err as Error).message }, 'player identity handling failed'),
              )
              .finally(() => enforceOnNewEvent(enforcement, serverId, e, isNew)),
          );
        } else if (e.type === 'ban.observed') {
          // #196: tie a ban the game logged to the panel's own ledger row.
          void inFlightWork.track(enforceOnNewEvent(enforcement, serverId, e, isNew));
        }
      }
    };
    if (wanted.source.kind === 'ssh') {
      const src = wanted.source;
      const status = startLogSourceStatus(redis, serverId, src.hostKeyFingerprint, log);
      const abort = tailSshLog({
        serverId,
        host: src.host,
        port: src.port,
        username: src.username,
        privateKey: src.privateKey,
        logPath: src.logPath,
        expectedHostKeyFingerprint: src.hostKeyFingerprint,
        log,
        onLine: (line) => {
          onLine(line);
          status.recordLine();
        },
        onStatus: (tailStatus) => {
          status.report(tailStatus);
          void diag.emit({
            component: 'worker-log-ingest',
            kind: tailStatus.state === 'connected' ? 'tail.started' : 'tail.stopped',
            severity: tailStatus.state === 'error' ? 'warn' : 'info',
            serverId,
            message: `ssh tail ${tailStatus.state} for ${src.username}@${src.host}:${src.port}${tailStatus.error ? ` (${tailStatus.error})` : ''}`,
            payload: {
              source: 'ssh',
              host: src.host,
              port: src.port,
              ...(tailStatus.error ? { error: tailStatus.error } : {}),
            },
          });
        },
        onHostKey: (fingerprint) => {
          // Trust on first use: pin the fingerprint so a later host-key change is refused.
          // Only an empty pin for the host this tail actually connected to is written, so a
          // tail still running against a replaced ssh_host cannot pin the old host's key.
          db.update(serverLogSources)
            .set({ hostKeyFingerprint: fingerprint, updatedAt: new Date() })
            .where(
              and(
                eq(serverLogSources.serverId, serverId),
                isNull(serverLogSources.hostKeyFingerprint),
                eq(serverLogSources.sshHost, src.host),
                eq(serverLogSources.sshPort, src.port),
              ),
            )
            .catch((err) =>
              log.warn({ err: (err as Error).message, serverId }, 'host key pin failed'),
            );
        },
      });
      return {
        abort: () => {
          abort();
          status.stop();
        },
      };
    }
    const container = `squad-${serverId}`;
    // The Docker timestamp of the last line handed to `onLine`, written to Postgres every
    // CURSOR_FLUSH_INTERVAL_MS and when the tail stops. A crash replays at most that window, which
    // the deterministic event ids dedupe. A failed read or write never stops the tail.
    let latestLineAt: string | undefined;
    let storedLineAt: string | undefined;
    const flushCursor = () => {
      const lastLineAt = latestLineAt;
      if (lastLineAt === undefined || lastLineAt === storedLineAt) return;
      storedLineAt = lastLineAt;
      void inFlightWork.track(
        db
          .insert(containerLogCursors)
          .values({ serverId, lastLineAt })
          .onConflictDoUpdate({
            target: containerLogCursors.serverId,
            set: { lastLineAt, updatedAt: new Date() },
          })
          .catch((err) => {
            storedLineAt = undefined;
            log.warn(
              { err: (err as Error).message, serverId },
              'container log cursor write failed',
            );
          }),
      );
    };
    const flushTimer = setInterval(flushCursor, CURSOR_FLUSH_INTERVAL_MS);
    let stopTail: (() => void) | undefined;
    let abortedBeforeDial = false;
    void inFlightWork.track(
      db
        .select({ lastLineAt: containerLogCursors.lastLineAt })
        .from(containerLogCursors)
        .where(eq(containerLogCursors.serverId, serverId))
        .then(([row]) => row?.lastLineAt)
        .catch((err) => {
          log.warn(
            { err: (err as Error).message, serverId },
            'container log cursor read failed; tail starts without since',
          );
          return undefined;
        })
        .then((since) => {
          if (abortedBeforeDial) return;
          storedLineAt = since;
          stopTail = tailContainerLogs({
            // One connection per tail: closing it is how the bridge stops the follow.
            openBridge,
            log,
            name: container,
            since,
            onLine: (line, dockerTs) => {
              onLine(line);
              if (dockerTs) latestLineAt = dockerTs;
            },
            onGap: ({ cursor, firstLineAt }) => {
              void diag.emit({
                component: 'worker-log-ingest',
                kind: 'log_ingest.gap',
                severity: 'warn',
                serverId,
                message: `log lines lost for ${container}: resumed at ${firstLineAt}, cursor was ${cursor}`,
                payload: { container, cursor, first_line_at: firstLineAt },
              });
            },
            onStarted: () => {
              void diag.emit({
                component: 'worker-log-ingest',
                kind: 'tail.started',
                severity: 'info',
                serverId,
                message: `tail started for ${container}`,
                payload: { container },
              });
            },
            onStopped: ({ reason, error }) => {
              clearInterval(flushTimer);
              flushCursor();
              // A stream that ended on its own (bridge restart, socket drop, Docker
              // restarting the container) must be re-dialled by the next reconcile.
              if (reason !== 'aborted') onDead();
              void diag.emit({
                component: 'worker-log-ingest',
                kind: 'tail.stopped',
                severity: 'info',
                serverId,
                message: `tail stopped for ${container} (${reason})`,
                payload: {
                  container,
                  reason,
                  ...(error ? { error } : {}),
                },
              });
            },
          });
        }),
    );
    const abort = () => {
      abortedBeforeDial = true;
      clearInterval(flushTimer);
      stopTail?.();
      flushCursor();
    };
    return { abort };
  }, diag);

  async function reconcile() {
    // Panel-hosted containers are tailed through the bridge; external
    // servers (runtime='external') only when an enabled SSH log source is
    // configured for them — their SquadGame.log lives on another host.
    const wanted: TailWanted[] = await listContainerTailTargets(db);
    if (encryptionKey) {
      const sshRows = await db
        .select({
          id: servers.id,
          beaconPort: serverSettings.beaconPort,
          host: serverLogSources.sshHost,
          port: serverLogSources.sshPort,
          username: serverLogSources.sshUser,
          blob: serverLogSources.sshPrivateKeyEncrypted,
          logPath: serverLogSources.logPath,
          hostKeyFingerprint: serverLogSources.hostKeyFingerprint,
          keyVersion: serverLogSources.keyVersion,
        })
        .from(serverLogSources)
        .innerJoin(servers, eq(servers.id, serverLogSources.serverId))
        .innerJoin(serverSettings, eq(servers.id, serverSettings.serverId))
        .where(
          and(
            eq(servers.runtime, 'external'),
            isNull(servers.deletedAt),
            eq(serverLogSources.enabled, true),
            eq(serverLogSources.kind, 'ssh'),
          ),
        );
      for (const r of sshRows) {
        try {
          const privateKey = decryptString(encryptionKey, deserializeBlob(Buffer.from(r.blob)));
          wanted.push({
            serverId: r.id,
            beaconPort: r.beaconPort,
            source: {
              kind: 'ssh',
              host: r.host,
              port: r.port,
              username: r.username,
              privateKey,
              logPath: r.logPath,
              hostKeyFingerprint: r.hostKeyFingerprint,
              keyVersion: r.keyVersion,
            },
          });
        } catch (err) {
          log.error(
            { err: (err as Error).message, serverId: r.id },
            'log source key decrypt failed',
          );
        }
      }
    }
    const active = await dropCutoverServers(redis, wanted);
    manager.reconcile(active);
  }

  // Stream readers that work outside the log tail: the alert rules of events
  // worker-rcon publishes (#27) and the chat worker-rcon receives over RCON
  // (#2). Each blocks on its own connection; the handlers use `redis`. The runner gates the
  // heartbeat on their iterations and on the reconcile pass, so a loop stuck in a handler or
  // a Redis call lets `worker.heartbeat_lost` fire. A quiet tail is not a stall and is not part
  // of the gate: a server may log nothing for hours.
  const consumerConnections: Redis[] = [];
  const consumerConnection = (): Redis => {
    const connection = redis.duplicate();
    connection.on('error', (err: Error) =>
      log.warn({ err: err.message }, 'stream consumer redis error (will retry)'),
    );
    consumerConnections.push(connection);
    return connection;
  };

  return {
    heartbeatStatus: () => `tails=${manager.size()}`,
    beforeFirstTick: async () => {
      geoLookup = await createMmdbLookup(process.env.GEOIP_DB_PATH);
      if (process.env.GEOIP_DB_PATH && !geoLookup) {
        log.info(
          { path: process.env.GEOIP_DB_PATH },
          'GeoLite2 database not found or unreadable — geo lookup disabled',
        );
      }
    },
    // A reconcile slower than the interval (database or bridge stall) must not stack:
    // overlapping runs would each dial tails and decrypt SSH keys, so the runner skips the call.
    ticks: [
      { intervalMs: RECONCILE_INTERVAL_MS, run: reconcile, failureMessage: 'reconcile failed' },
    ],
    loops: [
      {
        name: 'alert-stream',
        staleAfterMs: tickStaleAfterMs(CONSUMER_ITERATION_MS),
        run: ({ shouldStop, markProgress }) =>
          runAlertStreamConsumer(
            { db, redis, rules: alertRuleCache, sink: alertSink, log },
            consumerConnection(),
            shouldStop,
            markProgress,
          ),
      },
      {
        name: 'rcon-chat',
        staleAfterMs: tickStaleAfterMs(CONSUMER_ITERATION_MS),
        run: ({ shouldStop, markProgress }) =>
          runRconChatConsumer({ db, redis, log }, consumerConnection(), shouldStop, markProgress),
      },
    ],
    cleanup: async () => {
      stopLogRetentionSweep();
      stopLogLostSweep();
      clearInterval(geoIpRefreshTimer);
      manager.stopAll();
      if (!(await inFlightWork.drain(SHUTDOWN_DRAIN_MS))) {
        log.warn({ pending: inFlightWork.size }, 'in-flight log work did not finish before exit');
      }
      for (const connection of consumerConnections) await connection.quit().catch(() => undefined);
      await bridge.close();
    },
  };
}

runWorker({
  name: 'log-ingest',
  entrypoint: import.meta.url,
  postgres: { service: true },
  // Above the longest XREADGROUP BLOCK (<= 5 s), which the duplicated connections inherit.
  redis: { commandTimeoutMs: 15_000, logSource: 'log-ingest' },
  lifecycleDiag: false,
  setup,
});
