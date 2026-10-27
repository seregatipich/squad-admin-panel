import { BridgeClient } from '@squad/bridge-client';
import { relayAdminsCfgSyncOutbox, servers } from '@squad/db';
import {
  BRIDGE_SOCKET_DISABLED,
  DEFAULT_ITERATION_ALLOWANCE_MS,
  resolveBridgeSocket,
} from '@squad/shared-config';
import {
  redisReconnectDelayMs,
  requiredEnv,
  runWorker,
  type WorkerContext,
  type WorkerPlan,
} from '@squad/worker-kit';
import { and, eq, isNull } from 'drizzle-orm';
import Redis from 'ioredis';
import { observeBansCfg } from './bans-cfg-observer.js';
import { duplicateForBlockingRead } from './blocking-redis.js';
import {
  ADMINS_CFG_SYNC_GROUP,
  acknowledgeAndDeleteAdminsCfgEntry,
  handleAdminsCfgSyncEntry,
} from './delivery.js';
import { positiveIntEnv } from './env.js';
import { syncServerAdminsCfg } from './syncer.js';

const ADMINS_CFG_SYNC_STREAM_PREFIX = 'events:admins-cfg-sync:';

const SERVERS_REFRESH_MS = 30_000;
const DRIFT_INTERVAL_MS = positiveIntEnv('ADMINS_CFG_DRIFT_INTERVAL_MS', 5 * 60_000);
const STREAM_BLOCK_MS = 5_000;
// Pending-message claim cadence + minimum-idle window. A message that has
// been delivered to *some* consumer but not XACK'd within `RECLAIM_MIN_IDLE_MS`
// (e.g. because that consumer crashed, was renamed across restarts, or
// hit `state=unreachable`) is reclaimed by this consumer via XAUTOCLAIM
// and replayed. This is the bottom of the spec §2.7.7 retry stack.
const RECLAIM_INTERVAL_MS = positiveIntEnv('ADMINS_CFG_RECLAIM_INTERVAL_MS', 30_000);
const RECLAIM_MIN_IDLE_MS = positiveIntEnv('ADMINS_CFG_RECLAIM_MIN_IDLE_MS', 60_000);
// Cadence for draining the durable Postgres outbox onto the Redis streams
// (SYNC-1, #34). API and worker producers only write Postgres; this post-commit
// relay is the sole publisher for Admins.cfg streams.
const RELAY_INTERVAL_MS = positiveIntEnv('ADMINS_CFG_RELAY_INTERVAL_MS', 1_000);
const RELAY_XADD_TIMEOUT_MS = positiveIntEnv('ADMINS_CFG_RELAY_XADD_TIMEOUT_MS', 5_000);
// Cadence of the read-only `Bans.cfg` observation (issue #196): a line the game or a person removes
// is recorded as gone by the first read after the edit, so this is also the resolution of `gone_at`.
const BANS_CFG_OBSERVE_INTERVAL_MS = positiveIntEnv('BANS_CFG_OBSERVE_INTERVAL_MS', 60_000);
// Stable across restarts (one worker instance): a fresh name per start would
// leave a dead consumer entry behind in every stream's group after each deploy.
const CONSUMER_NAME = 'config-sync';

async function ensureGroup(redis: Redis, serverId: string): Promise<void> {
  try {
    await redis.xgroup(
      'CREATE',
      `${ADMINS_CFG_SYNC_STREAM_PREFIX}${serverId}`,
      ADMINS_CFG_SYNC_GROUP,
      '0',
      'MKSTREAM',
    );
  } catch (err) {
    if ((err as Error).message?.includes('BUSYGROUP')) return;
    throw err;
  }
}

function setup({
  log,
  db,
  redis,
}: WorkerContext<{ service: true }, { logSource: 'config-sync' }>): WorkerPlan {
  const redisUrl = requiredEnv('REDIS_URL', log);
  // The blocking stream read runs on its own connection, which outlives the main client's timeout.
  const streamRedis = duplicateForBlockingRead(redis, STREAM_BLOCK_MS);
  streamRedis.on('error', (err: Error) =>
    log.warn({ err: err.message }, 'stream read redis error (will retry)'),
  );
  const relayRedis = new Redis(redisUrl, {
    enableOfflineQueue: false,
    enableReadyCheck: true,
    maxRetriesPerRequest: 1,
    commandTimeout: RELAY_XADD_TIMEOUT_MS,
    retryStrategy: (times: number) => redisReconnectDelayMs(times),
  });
  relayRedis.on('error', (err: Error) =>
    log.warn({ err: err.message }, 'outbox relay redis error (will retry)'),
  );

  const socketPath = resolveBridgeSocket(process.env.PANEL_BRIDGE_SOCKET, process.env.NODE_ENV);
  if (socketPath === BRIDGE_SOCKET_DISABLED) {
    log.warn('host bridge disabled: PANEL_BRIDGE_SOCKET is unset outside production');
  }
  const bridge = new BridgeClient({
    socketPath,
    onLog: (msg, meta, level) => log[level ?? 'info']({ ...meta }, msg),
  });

  let activeServerIds = new Set<string>();
  const backoffByServer = new Map<string, { delayMs: number; nextAttemptAt: number }>();
  const ctx = { db, redis, bridge, log };

  async function refreshServerList(): Promise<void> {
    // External servers have no Admins.cfg under the panel's config tree; a
    // push there would only ever end in `unreachable` and a SYNC-5 alert.
    const rows = await db
      .select({ id: servers.id })
      .from(servers)
      .where(and(isNull(servers.deletedAt), eq(servers.runtime, 'container')));
    const next = new Set(rows.map((r) => r.id));
    for (const id of next) {
      if (!activeServerIds.has(id)) {
        await ensureGroup(redis, id);
      }
    }
    activeServerIds = next;
  }

  function shouldSkip(serverId: string): boolean {
    const b = backoffByServer.get(serverId);
    if (!b) return false;
    return Date.now() < b.nextAttemptAt;
  }

  function recordOutcome(serverId: string, ok: boolean): void {
    if (ok) {
      backoffByServer.delete(serverId);
      return;
    }
    const prev = backoffByServer.get(serverId)?.delayMs ?? 5_000;
    const next = Math.min(prev * 2, 5 * 60_000);
    backoffByServer.set(serverId, { delayMs: next, nextAttemptAt: Date.now() + next });
  }

  async function handleEntry(
    serverId: string,
    streamName: string,
    streamId: string,
    kv: string[],
  ): Promise<void> {
    const evIdx = kv.indexOf('event');
    if (evIdx < 0 || evIdx + 1 >= kv.length) {
      await acknowledgeAndDeleteAdminsCfgEntry(redis, streamName, streamId);
      return;
    }
    let event: unknown;
    try {
      event = JSON.parse(kv[evIdx + 1] ?? '{}');
    } catch (err) {
      log.warn(
        { err: (err as Error).message, streamId, serverId },
        'malformed admins-cfg-sync event',
      );
      await acknowledgeAndDeleteAdminsCfgEntry(redis, streamName, streamId);
      return;
    }

    const outcome = await handleAdminsCfgSyncEntry(ctx, {
      serverId,
      streamName,
      streamId,
      event,
    });
    recordOutcome(serverId, outcome === 'completed');
    if (outcome === 'retry') {
      log.warn({ serverId, streamId }, 'admins.cfg delivery left pending for retry');
    }
  }

  async function processStreamEvents(): Promise<void> {
    if (activeServerIds.size === 0) {
      await new Promise((r) => setTimeout(r, STREAM_BLOCK_MS));
      return;
    }
    const streamArgs: string[] = [];
    const ids: string[] = [];
    for (const id of activeServerIds) {
      if (shouldSkip(id)) continue;
      streamArgs.push(`${ADMINS_CFG_SYNC_STREAM_PREFIX}${id}`);
      ids.push('>');
    }
    if (streamArgs.length === 0) {
      await new Promise((r) => setTimeout(r, 1000));
      return;
    }
    let result: Array<[string, Array<[string, string[]]>]> | null = null;
    try {
      result = (await streamRedis.xreadgroup(
        'GROUP',
        ADMINS_CFG_SYNC_GROUP,
        CONSUMER_NAME,
        'COUNT',
        '50',
        'BLOCK',
        STREAM_BLOCK_MS,
        'STREAMS',
        ...streamArgs,
        ...ids,
      )) as Array<[string, Array<[string, string[]]>]> | null;
    } catch (err) {
      const msg = (err as Error).message;
      // A missing per-server stream/group makes the multiplexed XREADGROUP
      // reject NOGROUP for the WHOLE batch, stalling sync for every server.
      // Two causes: the server was soft-deleted (SYNC-5), or Redis lost the
      // group of a server that is still active (data loss, a manual XGROUP
      // DESTROY). Re-query the server list so a vanished id is dropped (and
      // its group is not re-created), prune its backoff, then re-create the
      // group of every server still active — `refreshServerList` alone only
      // creates groups for new ids (#873). The pause keeps a group that
      // cannot be re-created from turning this into a hot loop.
      if (/NOGROUP|no such key/i.test(msg)) {
        log.info({ err: msg }, 'xreadgroup NOGROUP — refreshing server list');
        await refreshServerList().catch((refreshErr) =>
          log.warn(
            { err: (refreshErr as Error).message },
            'server-list refresh after NOGROUP failed',
          ),
        );
        for (const id of backoffByServer.keys()) {
          if (!activeServerIds.has(id)) backoffByServer.delete(id);
        }
        for (const id of activeServerIds) {
          await ensureGroup(redis, id).catch((groupErr) =>
            log.warn(
              { serverId: id, err: (groupErr as Error).message },
              'consumer group re-create after NOGROUP failed',
            ),
          );
        }
        await new Promise((r) => setTimeout(r, 1000));
        return;
      }
      log.warn({ err: msg }, 'xreadgroup failed');
      await new Promise((r) => setTimeout(r, 1000));
      return;
    }
    if (!result) return;
    for (const [streamName, entries] of result) {
      const serverId = streamName.slice(ADMINS_CFG_SYNC_STREAM_PREFIX.length);
      for (const [streamId, kv] of entries) {
        // An earlier entry of this batch may have put the server into backoff; the rest stay
        // pending and are replayed by the reclaim sweep once it has passed.
        if (shouldSkip(serverId)) break;
        try {
          await handleEntry(serverId, streamName, streamId, kv);
        } catch (err) {
          log.error({ serverId, streamId, err: (err as Error).message }, 'admins.cfg sync failed');
          recordOutcome(serverId, false);
          // do NOT XACK so the message is re-delivered on next read after backoff.
        }
      }
    }
  }

  let stopped = false;

  async function reclaimPendingMessages(): Promise<void> {
    // For every active server, take over any messages that have been
    // pending in the consumer group for more than RECLAIM_MIN_IDLE_MS
    // and replay them. This handles three scenarios:
    //   (a) a previous consumer crashed mid-handle
    //   (b) a previous consumer restarted and left its pending list
    //       unacked
    //   (c) the unreachable-and-not-acked branch in
    //       processStreamEvents: if the bridge stays unreachable longer
    //       than the drift sweep but new mutations keep arriving, the
    //       earlier messages must still get replayed once the bridge
    //       comes back.
    for (const serverId of activeServerIds) {
      if (stopped) return;
      // Honour the server's failure backoff, like the read path and drift sweep:
      // replaying an unreachable server's messages every pass only adds bridge
      // load and `sync_failed` audit rows.
      if (shouldSkip(serverId)) continue;
      const stream = `${ADMINS_CFG_SYNC_STREAM_PREFIX}${serverId}`;
      try {
        // ioredis types for XAUTOCLAIM are loose; cast to a tuple of
        // [nextStartId, claimedEntries[], deletedIds[]].
        const result = (await redis.xautoclaim(
          stream,
          ADMINS_CFG_SYNC_GROUP,
          CONSUMER_NAME,
          RECLAIM_MIN_IDLE_MS,
          '0-0',
          'COUNT',
          50,
        )) as [string, Array<[string, string[]]>, string[]];
        const claimed = result?.[1] ?? [];
        if (claimed.length === 0) continue;
        log.info(
          { serverId, claimed: claimed.length },
          'reclaimed pending admins-cfg-sync messages',
        );
        for (const [streamId, kv] of claimed) {
          if (shouldSkip(serverId)) break;
          try {
            await handleEntry(serverId, stream, streamId, kv);
          } catch (err) {
            log.error(
              { serverId, streamId, err: (err as Error).message },
              'reclaimed message handler failed',
            );
            recordOutcome(serverId, false);
            // leave unacked; next reclaim cycle picks it up.
          }
        }
      } catch (err) {
        // ioredis throws if the stream / group doesn't exist yet — fine,
        // refreshServerList recreates the group lazily.
        const msg = (err as Error).message;
        if (
          !msg.includes('NOGROUP') &&
          !msg.includes('no such key') &&
          !msg.includes('Unknown command')
        ) {
          log.warn({ serverId, err: msg }, 'xautoclaim failed');
        }
      }
    }
  }

  async function relayOutbox(): Promise<void> {
    try {
      const { relayed } = await relayAdminsCfgSyncOutbox(db, relayRedis, {
        streamPrefix: ADMINS_CFG_SYNC_STREAM_PREFIX,
        xaddTimeoutMs: RELAY_XADD_TIMEOUT_MS,
      });
      if (relayed > 0) log.info({ relayed }, 'relayed admins-cfg-sync outbox rows');
    } catch (err) {
      log.warn({ err: (err as Error).message }, 'admins-cfg-sync outbox relay failed');
    }
  }

  async function driftSweep(): Promise<void> {
    for (const serverId of activeServerIds) {
      if (stopped) return;
      if (shouldSkip(serverId)) continue;
      try {
        const result = await syncServerAdminsCfg(ctx, serverId, {
          reason: 'drift_check',
          actorPlayerId: null,
          forceWrite: false,
          mode: 'passive',
        });
        recordOutcome(serverId, result.state !== 'unreachable');
        if (result.state === 'drift') {
          log.warn(
            { serverId, expected: result.expectedHash, actual: result.actualHash },
            'admins.cfg drift detected — awaiting force-sync',
          );
        }
      } catch (err) {
        log.error({ serverId, err: (err as Error).message }, 'drift sweep failed');
        recordOutcome(serverId, false);
      }
    }
  }

  async function bansCfgSweep(): Promise<void> {
    for (const serverId of activeServerIds) {
      if (stopped) return;
      try {
        await observeBansCfg(ctx, serverId);
      } catch (err) {
        log.error({ serverId, err: (err as Error).message }, 'Bans.cfg observation failed');
      }
    }
  }

  return {
    heartbeatStatus: () => `servers=${activeServerIds.size}`,
    // Connect eagerly for the log line, but do NOT die if the bridge is not up: `BridgeClient`
    // dials on demand (`packages/bridge-client/src/client.ts`), so the per-server sync reconnects
    // on its own. Nothing else on this boot path needs it, and exiting here meant no heartbeat,
    // so the worker read as dead rather than degraded.
    beforeFirstTick: () =>
      bridge
        .connect()
        .catch((err: Error) => log.warn({ err: err.message }, 'bridge not reachable at startup')),
    // The startup passes run in this order: the server list first, then the boot-time reclaim
    // (picks up anything a prior process left pending) and the boot-time post-commit relay
    // (publishes durable rows left by producers or a previous run). Sweeps can outlast their
    // interval (bridge and RCON waits); the runner skips a call while the previous pass runs, so
    // two passes never replay the same work, and waits for the passes in flight at shutdown
    // before the bridge and Redis are closed under them.
    ticks: [
      {
        intervalMs: SERVERS_REFRESH_MS,
        run: refreshServerList,
        failureMessage: 'server-list refresh failed',
      },
      {
        intervalMs: RECLAIM_INTERVAL_MS,
        run: reclaimPendingMessages,
        failureMessage: 'reclaim sweep failed',
        firstRunFailure: 'log',
      },
      {
        intervalMs: RELAY_INTERVAL_MS,
        run: relayOutbox,
        failureMessage: 'outbox relay sweep failed',
      },
      {
        intervalMs: BANS_CFG_OBSERVE_INTERVAL_MS,
        run: bansCfgSweep,
        failureMessage: 'Bans.cfg observation sweep failed',
      },
      {
        intervalMs: DRIFT_INTERVAL_MS,
        run: driftSweep,
        failureMessage: 'drift sweep failed',
        runAtStartup: false,
      },
    ],
    // The stream loop completes an iteration at least every few seconds; one wedged inside a
    // delivery stops the beats, so the key ages out and `worker.heartbeat_lost` fires instead of
    // reporting a healthy sync worker.
    loops: [
      {
        name: 'admins-cfg-stream',
        staleAfterMs: DEFAULT_ITERATION_ALLOWANCE_MS,
        run: async ({ shouldStop, markProgress }) => {
          log.info({ consumer: CONSUMER_NAME }, 'worker-config-sync ready');
          while (!shouldStop()) {
            await processStreamEvents();
            markProgress();
          }
        },
        // The sweeps stop between servers once shutdown starts.
        stop: () => {
          stopped = true;
        },
      },
    ],
    cleanup: async () => {
      await bridge.close().catch(() => undefined);
      await relayRedis.quit().catch(() => undefined);
      await streamRedis.quit().catch(() => undefined);
    },
  };
}

runWorker({
  name: 'config-sync',
  entrypoint: import.meta.url,
  postgres: { service: true },
  redis: { logSource: 'config-sync' },
  lifecycleDiag: false,
  setup,
});
