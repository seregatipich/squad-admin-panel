import type { DatabaseClient } from '@squad/db';
import {
  DISCORD_ROLE_SYNC_GROUP,
  DISCORD_ROLE_SYNC_STATUS_KEY,
  DISCORD_ROLE_SYNC_STREAM,
  type DiscordRoleSyncRequest,
  discordRoleSyncRequest,
} from '@squad/shared-types';
import { runStreamConsumer, type StreamConsumerOptions } from '@squad/worker-kit';
import type Redis from 'ioredis';
import type { Logger } from 'pino';
import type { DiscordFailure } from './discord-rest.js';
import {
  type DiscordBotContext,
  loadDiscordBotContext,
  type RoleSyncDeps,
  reconcileLinkedPlayers,
  syncPlayerDiscordRoles,
} from './role-sync.js';

/** Consumer group every worker-discord process shares on the role-sync stream. */
export const ROLE_SYNC_CONSUMER_GROUP = DISCORD_ROLE_SYNC_GROUP;
/** How long the last-outcome status survives without a refresh, in seconds. */
const STATUS_TTL_SECONDS = 7 * 24 * 3600;

/**
 * Parses the `payload` field out of a raw XREADGROUP field array (matching the
 * API's `publishDiscordRoleSync` XADD) and validates it. Returns `null` for a
 * malformed request instead of throwing, so one bad entry never stalls the loop.
 */
export function parseRoleSyncRequest(fields: string[]): DiscordRoleSyncRequest | null {
  const idx = fields.indexOf('payload');
  const raw = idx >= 0 ? fields[idx + 1] : undefined;
  if (!raw) return null;
  try {
    const parsed = discordRoleSyncRequest.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Publishes the last sync outcome so `GET /api/v1/integrations/discord/role-mappings`
 * — and through it the settings page — can show an operator that the sync is
 * broken. Without this a bot missing Manage Roles would fail invisibly, which
 * is exactly the failure mode DISCORD-5's acceptance criteria forbid.
 */
async function publishStatus(
  redis: Redis,
  log: Logger,
  failure: DiscordFailure | null,
): Promise<void> {
  const status = {
    state: failure ? 'error' : 'ok',
    reason: failure?.reason ?? null,
    message: failure?.message ?? null,
    checked_at: new Date().toISOString(),
  };
  try {
    await redis.set(DISCORD_ROLE_SYNC_STATUS_KEY, JSON.stringify(status), 'EX', STATUS_TTL_SECONDS);
  } catch (err) {
    log.warn({ err: (err as Error).message }, 'discord role-sync status publish failed');
  }
}

export interface RunRoleSyncLoopOpts
  extends Pick<
    StreamConsumerOptions<DiscordRoleSyncRequest>,
    | 'shouldStop'
    | 'onIteration'
    | 'now'
    | 'blockMs'
    | 'batchSize'
    | 'reclaimMinIdleMs'
    | 'reclaimBatchSize'
  > {
  redis: Redis;
  db: DatabaseClient;
  encryptionKey: Buffer;
  fetchImpl: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  log: Logger;
  group?: string;
  consumer?: string;
  /** Overridable so tests can inject a bot context without a database. */
  loadBotContext?: (db: DatabaseClient, encryptionKey: Buffer) => Promise<DiscordBotContext | null>;
  /** Reconcile interval; `0` disables the periodic tick (the stream still works). */
  reconcileIntervalMs?: number;
}

/**
 * worker-discord's role-sync consumer (DISCORD-5, #152): reads
 * `discord:role-sync` requests and drives each named player's Discord roles to
 * what the panel says, plus an hourly full reconcile that repairs drift in
 * both directions.
 *
 * Requests are acked whether or not a sync actually happened — including while
 * the Discord bot is unconfigured. Redelivery would not help (the bot is still
 * unconfigured a second later) and the reconcile tick re-derives everything
 * once the operator finishes the setup, so nothing is lost by acking.
 *
 * Full-reconcile requests (`player_id: null`) that arrive in the same batch
 * are coalesced into one sweep: a burst of mapping edits or repeated clicks
 * on the manual reconcile button queues one pass, not one per click. The
 * sweep checks `shouldStop` between players so shutdown never waits for it.
 *
 * The consumer group is created inside the loop and retried on failure (for
 * example `LOADING` right after a Redis restart), so a transient Redis error
 * never ends the loop. Requests a dead consumer left pending are reclaimed
 * with XAUTOCLAIM; each reclaimed request is isolated, so one that keeps
 * failing never blocks the others.
 */
export function runRoleSyncLoop(opts: RunRoleSyncLoopOpts): Promise<void> {
  const {
    redis,
    db,
    encryptionKey,
    log,
    group = ROLE_SYNC_CONSUMER_GROUP,
    consumer = `discord-role-sync-${process.pid}`,
    shouldStop,
    loadBotContext = loadDiscordBotContext,
    reconcileIntervalMs = 0,
    now = Date.now,
    onIteration,
    ...streamOptions
  } = opts;

  let nextReconcileAt =
    reconcileIntervalMs > 0 ? now() + reconcileIntervalMs : Number.POSITIVE_INFINITY;

  const buildDeps = (context: DiscordBotContext): RoleSyncDeps => ({
    db,
    guildId: context.guildId,
    botToken: context.botToken,
    fetchImpl: opts.fetchImpl,
    sleep: opts.sleep,
    log,
  });

  /** Tracks full reconciles within one loop pass so duplicates are coalesced. */
  interface BatchState {
    reconciled: boolean;
  }

  const handleRequest = async (
    request: DiscordRoleSyncRequest,
    batch: BatchState = { reconciled: false },
  ): Promise<void> => {
    if (request.player_id === null && batch.reconciled) {
      log.debug({ reason: request.reason }, 'discord full reconcile coalesced into this batch');
      return;
    }
    const context = await loadBotContext(db, encryptionKey);
    if (!context) {
      log.debug(
        { reason: request.reason },
        'discord role sync skipped — bot token or guild not configured',
      );
      return;
    }
    const deps = buildDeps(context);
    if (request.player_id === null) {
      batch.reconciled = true;
      const summary = await reconcileLinkedPlayers(deps, { shouldStop });
      await publishStatus(redis, log, summary.lastError);
      return;
    }
    const result = await syncPlayerDiscordRoles(deps, request.player_id);
    // An unlinked player or a non-member never exercised the bot's permissions, so
    // publishing "ok" here would hide an error recorded by the last full reconcile.
    if (result.outcome === 'not_linked' || result.outcome === 'not_a_guild_member') return;
    await publishStatus(redis, log, result.error ?? null);
  };

  let passBatch: BatchState = { reconciled: false };
  return runStreamConsumer({
    ...streamOptions,
    redis,
    log,
    group,
    consumer,
    shouldStop,
    now,
    discoverStreams: async () => [DISCORD_ROLE_SYNC_STREAM],
    bootStartId: '0',
    reclaimIntervalMs: 0,
    parse: (_stream, fields) => parseRoleSyncRequest(fields),
    handle: (request) => handleRequest(request, passBatch),
    onIteration: async () => {
      passBatch = { reconciled: false };
      await onIteration?.();
      if (now() < nextReconcileAt) return;
      nextReconcileAt = now() + reconcileIntervalMs;
      try {
        await handleRequest({ player_id: null, reason: 'scheduled_reconcile' });
      } catch (err) {
        log.error({ err: (err as Error).message }, 'scheduled discord role reconcile failed');
      }
    },
  });
}
