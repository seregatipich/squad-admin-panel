import { BridgeClient } from '@squad/bridge-client';
import { ChatFlagDetector, handleChat, PlayerIdCache } from '@squad/chat-ingest';
import {
  createDatabaseClient,
  createMmdbLookup,
  serverLogSources,
  serverSettings,
  servers,
} from '@squad/db';
import { createDiag } from '@squad/diag';
import {
  allProgressing,
  createGracefulShutdownController,
  createProgressGate,
  redisSinkStream,
  startHeartbeat,
  tickStaleAfterMs,
} from '@squad/shared-config';
import { logSourceStatusKey } from '@squad/shared-types';
import { and, eq, isNull } from 'drizzle-orm';
import Redis from 'ioredis';
import pino, { multistream } from 'pino';
import { sinkDepsFromEnv } from './alerts/sink.js';
import { AlertRuleCache, handleAlertEvent } from './alerts/store.js';
import { runAlertStreamConsumer } from './alerts/stream.js';
import { handleAutomationChat } from './automation/chat.js';
import { BannedIpRuleCache } from './banip/rules-cache.js';
import { BannedNameRuleCache } from './banname/rules-cache.js';
import { handleChatCommand } from './chat/commands.js';
import { claimChatLine, claimReport } from './chat/dedupe.js';
import { runRconChatConsumer } from './chat/rcon-chat.js';
import { CombatBatcher, flushCombatLines } from './combat/batcher.js';
import { summarizeDrops } from './combat/drop-summary.js';
import { CombatLookups } from './combat/lookups.js';
import { enforceOnNewEvent } from './connect-enforcement.js';
import { decrypt, deserialize, loadEncryptionKey } from './crypto.js';
import { dropCutoverServers } from './cutover.js';
import { persistIsNewEvent } from './event-store.js';
import { ExternalBanCache } from './external-ban/cache.js';
import { GeoIpProvider } from './geoip/provider.js';
import { TailManager, type TailWanted } from './manager.js';
import { DEFAULT_SEED_ONLINE_THRESHOLD, handleMatchCommand } from './match/store.js';
import { handleMatchClose } from './match-roster/store.js';
import { LogIngestor } from './parser/ingest.js';
import { handlePlayerConnected } from './player-identity/store.js';
import { publish } from './publish.js';
import { publishRconRefreshHint } from './rcon-hint.js';
import { handleReport } from './report/store.js';
import { scheduleLogRetentionSweep } from './retention.js';
import { singleFlight } from './single-flight.js';
import { tailSshLog } from './ssh-tail.js';
import { tailContainerLogs } from './tail.js';
import { listContainerTailTargets } from './tail-targets.js';
import { handleVote } from './vote/store.js';
import { WorkTracker } from './work-tracker.js';

/** How often the GeoIP refresh is re-evaluated; the database itself is only re-downloaded weekly. */
const GEOIP_REFRESH_CHECK_MS = 60 * 60 * 1000;

/** Cadence of the tail reconcile pass. */
const RECONCILE_INTERVAL_MS = 15_000;

/** Pause between iterations of a stream consumer loop: the longest blocking read (`DEFAULT_BLOCK_MS`). */
const CONSUMER_ITERATION_MS = 1_000;

/** Longest shutdown waits for queued match/vote/report/combat work; the container grace period is 30 s. */
const SHUTDOWN_DRAIN_MS = 10_000;

const requiredEnv = (name: string): string => {
  const v = process.env[name];
  if (!v) {
    console.error(`fatal: ${name} is required`);
    process.exit(1);
  }
  return v;
};

async function main() {
  const db = createDatabaseClient(requiredEnv('DATABASE_URL'));
  const redis = new Redis(requiredEnv('REDIS_URL'), {
    maxRetriesPerRequest: null,
    // Fails a command during a Redis blip instead of hanging the loop. Above the
    // longest XREADGROUP BLOCK (<= 5 s), which the duplicated connections inherit.
    commandTimeout: 15_000,
    enableReadyCheck: true,
    retryStrategy: (times: number) => Math.min(2000, 200 * 2 ** Math.min(times, 6)),
  });
  const log = pino(
    { level: process.env.LOG_LEVEL ?? 'info', base: { service: 'worker-log-ingest' } },
    multistream([
      { stream: process.stdout },
      { stream: redisSinkStream({ redis, defaultSource: 'log-ingest' }) },
    ]),
  );
  redis.on('error', (err: Error) => log.warn({ err: err.message }, 'redis error (will retry)'));
  redis.on('reconnecting', (delay: number) => log.info({ delay }, 'redis reconnecting'));
  const openBridge = () =>
    new BridgeClient({
      socketPath: process.env.BRIDGE_SOCKET ?? '/run/panel-host-bridge/bridge.sock',
      onLog: (m, meta, level) => log[level ?? 'info']({ ...meta }, m),
    });
  const bridge = openBridge();

  const diag = createDiag({ redis, log });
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
  const geoLookup = await createMmdbLookup(process.env.GEOIP_DB_PATH);
  if (process.env.GEOIP_DB_PATH && !geoLookup) {
    log.info(
      { path: process.env.GEOIP_DB_PATH },
      'GeoLite2 database not found or unreadable — geo lookup disabled',
    );
  }

  const seedThreshold =
    Number(process.env.MATCH_SEED_ONLINE_THRESHOLD) || DEFAULT_SEED_ONLINE_THRESHOLD;

  const chatFlagDetector = new ChatFlagDetector(db);
  // Shared by chat archiving and chat commands so a sender is resolved once.
  const playerIds = new PlayerIdCache();
  // Rosters, player ids and open matches reused across combat lines (and shared
  // with chat for ids), so a damage line does not repeat the same lookups.
  const combatLookups = new CombatLookups({ playerIds });
  const bannedNameCache = new BannedNameRuleCache(db, undefined, {
    onRegexTimeout: (ruleId) =>
      log.warn({ ruleId }, 'banned-name regex rule exceeded its time budget; treated as no match'),
  });
  const bannedIpCache = new BannedIpRuleCache(db, undefined, (ruleId) =>
    log.warn({ ruleId }, 'banned-ip rule skipped: pattern does not parse'),
  );
  const externalBanCache = new ExternalBanCache(db, redis);
  const alertRuleCache = new AlertRuleCache(db, {
    onInvalidRule: (ruleId, reason) =>
      log.warn({ ruleId, reason }, 'alert rule skipped: invalid config'),
  });
  const alertSink = sinkDepsFromEnv();
  const enforcement = { db, redis, log, bannedNameCache, bannedIpCache, externalBanCache };
  // Match/vote/report/combat work runs behind each tail's queues; shutdown
  // waits for it so it does not meet a closed Redis connection.
  const inFlightWork = new WorkTracker();

  const manager = new TailManager((wanted, onDead) => {
    const { serverId, beaconPort } = wanted;
    log.info({ serverId, beaconPort, source: wanted.source.kind }, 'attaching log tail');
    let matchChain: Promise<void> = Promise.resolve();
    let voteChain: Promise<void> = Promise.resolve();
    // Serialized like voteChain/matchChain: two duplicate !report lines
    // handled concurrently would otherwise race the dedup read-then-write
    // in report/store.ts (#63 finding 941).
    let reportChain: Promise<void> = Promise.resolve();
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
        diag
          .emit({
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
          })
          .catch(() => undefined);
      },
      onSquadFatal: (report) => {
        diag
          .emit({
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
          })
          .catch(() => undefined);
      },
      onReport: (report) => {
        // The same report can also arrive over worker-rcon's chat feed
        // (chat/rcon-chat.ts); the claim keeps it to one record.
        reportChain = inFlightWork.track(
          reportChain
            .then(async () => {
              if (await claimReport(redis, serverId, report)) {
                await handleReport(db, redis, { serverId, report });
              }
            })
            .catch((err) => log.error({ err: (err as Error).message }, 'report handling failed')),
        );
      },
      onMatch: (command) => {
        // The open match changes under the combat lines' cached lookup; drop it
        // before and after the match rows are written.
        combatLookups.invalidateMatch(serverId);
        matchChain = inFlightWork.track(
          matchChain
            .then(() => handleMatchCommand(db, redis, command, { seedThreshold }))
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
        // AUTO-4 (#75): answer in-game `!stats`/`!rules`/`!report` over RCON.
        // Independent of the chat-message record above; `!report` delegates the
        // report record itself to REPORT-1 via the ingestor's onReport path.
        // AUTO-1 (#72): fire automation rules whose chat_keyword condition
        // matches this line (chat is not on the event stream the automation
        // worker reads, so it is evaluated here).
        // Squad builds that log chat also deliver it over RCON (see
        // chat/rcon-chat.ts); the claim keeps each line to one reaction.
        claimChatLine(redis, serverId, chat)
          .then((first) => {
            if (!first) return;
            handleChatCommand(db, redis, { serverId, chat, playerIds }).catch((err) =>
              log.error({ err: (err as Error).message }, 'chat command handling failed'),
            );
            handleAutomationChat(db, redis, { serverId, chat }).catch((err) =>
              log.error({ err: (err as Error).message }, 'automation chat handling failed'),
            );
          })
          .catch((err) => log.error({ err: (err as Error).message }, 'chat reaction claim failed'));
      },
      onVote: (command) => {
        voteChain = inFlightWork.track(
          voteChain
            .then(() => handleVote(db, redis, command))
            .then(() => undefined)
            .catch((err) => log.error({ err: (err as Error).message }, 'vote handling failed')),
        );
      },
      onCombat: (command) => {
        inFlightWork.track(combatBatcher.add({ type: 'combat', command }));
      },
      onVehicle: (command) => {
        inFlightWork.track(combatBatcher.add({ type: 'vehicle', command }));
      },
    });
    const onLine = (line: string) => {
      const events = ingestor.ingest(line);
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
          alerts
            .then(async () => handlePlayerConnected(db, e, (await geoIp.getLookup()) ?? geoLookup))
            .catch((err) =>
              log.error({ err: (err as Error).message }, 'player identity handling failed'),
            )
            .finally(() => enforceOnNewEvent(enforcement, serverId, e, isNew));
        }
        if (e.type === 'player.name_changed') {
          void enforceOnNewEvent(enforcement, serverId, e, isNew);
        }
      }
    };
    if (wanted.source.kind === 'ssh') {
      const src = wanted.source;
      const statusKey = logSourceStatusKey(serverId);
      let lines = 0;
      let lastLineAt: string | null = null;
      let lastStatus: { state: string; error: string | null; hostKeyFingerprint: string | null } = {
        state: 'connecting',
        error: null,
        hostKeyFingerprint: src.hostKeyFingerprint,
      };
      let lastWriteAt = 0;
      const writeStatus = () => {
        lastWriteAt = Date.now();
        redis
          .set(
            statusKey,
            JSON.stringify({
              state: lastStatus.state,
              ts: new Date().toISOString(),
              error: lastStatus.error,
              host_key_fingerprint: lastStatus.hostKeyFingerprint,
              lines,
              last_line_at: lastLineAt,
            }),
            'EX',
            600,
          )
          .catch((err) =>
            log.warn({ err: (err as Error).message }, 'log-source status write failed'),
          );
      };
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
          lines += 1;
          lastLineAt = new Date().toISOString();
          onLine(line);
          if (Date.now() - lastWriteAt > 30_000) writeStatus();
        },
        onStatus: (status) => {
          lastStatus = status;
          writeStatus();
          diag
            .emit({
              component: 'worker-log-ingest',
              kind: status.state === 'connected' ? 'tail.started' : 'tail.stopped',
              severity: status.state === 'error' ? 'warn' : 'info',
              serverId,
              message: `ssh tail ${status.state} for ${src.username}@${src.host}:${src.port}${status.error ? ` (${status.error})` : ''}`,
              payload: {
                source: 'ssh',
                host: src.host,
                port: src.port,
                ...(status.error ? { error: status.error } : {}),
              },
            })
            .catch(() => undefined);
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
          redis.del(statusKey).catch(() => undefined);
        },
      };
    }
    const abort = tailContainerLogs({
      // One connection per tail: closing it is how the bridge stops the follow.
      openBridge,
      log,
      name: `squad-${serverId}`,
      onLine,
      onStarted: () => {
        diag
          .emit({
            component: 'worker-log-ingest',
            kind: 'tail.started',
            severity: 'info',
            serverId,
            message: `tail started for squad-${serverId}`,
            payload: { container: `squad-${serverId}` },
          })
          .catch(() => undefined);
      },
      onStopped: ({ reason, error }) => {
        // A stream that ended on its own (bridge restart, socket drop, Docker
        // restarting the container) must be re-dialled by the next reconcile.
        if (reason !== 'aborted') onDead();
        diag
          .emit({
            component: 'worker-log-ingest',
            kind: 'tail.stopped',
            severity: 'info',
            serverId,
            message: `tail stopped for squad-${serverId} (${reason})`,
            payload: {
              container: `squad-${serverId}`,
              reason,
              ...(error ? { error } : {}),
            },
          })
          .catch(() => undefined);
      },
    });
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
          const privateKey = decrypt(encryptionKey, deserialize(Buffer.from(r.blob)));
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
    reconcileProgress.markProgress();
  }

  // The heartbeat reports the loops that keep this worker useful: the tail
  // reconcile pass (re-dials dead tails) and the two stream consumers. Each
  // marks progress when an iteration completes, so a blocking read that returns
  // empty (an idle stream) counts and a loop stuck in a handler or a Redis call
  // does not; once any of them is silent for its stale-after window the beats
  // stop, the key ages out and `worker.heartbeat_lost` fires. A quiet tail is
  // not a stall and is not part of the gate: a server may log nothing for hours.
  const reconcileProgress = createProgressGate({
    staleAfterMs: tickStaleAfterMs(RECONCILE_INTERVAL_MS),
  });
  const alertConsumerProgress = createProgressGate({
    staleAfterMs: tickStaleAfterMs(CONSUMER_ITERATION_MS),
  });
  const rconChatConsumerProgress = createProgressGate({
    staleAfterMs: tickStaleAfterMs(CONSUMER_ITERATION_MS),
  });
  const stopHeartbeat = startHeartbeat({
    redis,
    name: 'log-ingest',
    shouldPublish: allProgressing([
      reconcileProgress,
      alertConsumerProgress,
      rconChatConsumerProgress,
    ]),
    statusFn: () => `tails=${manager.size()}`,
    onError: (err) => log.warn({ err: err.message }, 'heartbeat publish failed'),
  });

  // Stream readers that work outside the log tail: the alert rules of events
  // worker-rcon publishes (#27) and the chat worker-rcon receives over RCON
  // (#2). Each blocks on its own connection; the handlers use `redis`.
  let stopping = false;
  const consumerConnections = [redis.duplicate(), redis.duplicate()] as const;
  for (const connection of consumerConnections) {
    connection.on('error', (err: Error) =>
      log.warn({ err: err.message }, 'stream consumer redis error (will retry)'),
    );
  }
  const consumerLoops = [
    runAlertStreamConsumer(
      { db, redis, rules: alertRuleCache, sink: alertSink, log },
      consumerConnections[0],
      () => stopping,
      alertConsumerProgress.markProgress,
    ),
    runRconChatConsumer(
      { db, redis, playerIds, log },
      consumerConnections[1],
      () => stopping,
      rconChatConsumerProgress.markProgress,
    ),
  ].map((loop) =>
    loop.catch((err: Error) => log.error({ err: err.message }, 'stream consumer stopped')),
  );

  let interval: NodeJS.Timeout | null = null;
  const shutdown = createGracefulShutdownController({
    cleanup: async (sig) => {
      log.info({ sig }, 'shutdown');
      stopping = true;
      stopHeartbeat();
      stopLogRetentionSweep();
      clearInterval(geoIpRefreshTimer);
      if (interval) clearInterval(interval);
      manager.stopAll();
      await Promise.all(consumerLoops);
      if (!(await inFlightWork.drain(SHUTDOWN_DRAIN_MS))) {
        log.warn({ pending: inFlightWork.size }, 'in-flight log work did not finish before exit');
      }
      for (const connection of consumerConnections) await connection.quit().catch(() => undefined);
      await redis.quit().catch(() => undefined);
      await bridge.close();
    },
    onError: (err) => log.error({ err: err.message }, 'shutdown failed'),
  });

  await reconcile();
  await shutdown.markReady();
  if (shutdown.isShutdownRequested()) return;
  // A reconcile slower than the interval (database or bridge stall) must not
  // stack: overlapping runs would each dial tails and decrypt SSH keys.
  const reconcileOnce = singleFlight(reconcile);
  interval = setInterval(() => {
    reconcileOnce().catch((err) => log.error({ err: (err as Error).message }, 'reconcile failed'));
  }, RECONCILE_INTERVAL_MS);

  log.info('worker-log-ingest ready');
}

main().catch((err) => {
  console.error('fatal:', err);
  process.exit(1);
});
