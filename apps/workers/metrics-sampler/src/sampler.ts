import type { BridgeClient } from '@squad/bridge-client';
import {
  CONTAINER_METRICS_MAXLEN,
  CONTAINER_METRICS_TTL_SECONDS,
  HOST_METRICS_MAXLEN,
  HOST_METRICS_STREAM,
  packHostMetrics,
} from '@squad/shared-config';
import type Redis from 'ioredis';
import type { Logger } from 'pino';

export interface RunSamplerOpts {
  bridge: Pick<BridgeClient, 'hostMetrics' | 'containerStatsBatch'>;
  redis: Pick<Redis, 'xadd' | 'expire' | 'scan' | 'mget'>;
  log: Logger;
  intervalMs?: number;
  /** Runs every {@link REDIS_MEMORY_CHECK_EVERY_TICKS} ticks (about a minute at the default interval). */
  checkRedisMemory?: () => Promise<void>;
  /**
   * Called each time a sampling pass finishes, whatever its outcome. A pass
   * that never finishes (a bridge call that never answers) leaves it
   * uncalled, which is how the worker's heartbeat notices a wedged sampler.
   */
  onTickSettled?: () => void;
}

const REDIS_MEMORY_CHECK_EVERY_TICKS = 4;

const RCON_STATUS_PREFIX = 'rcon:status:';

/** Parses a stored `rcon:status:<id>` value; anything but a JSON object yields `null`. */
function parseRconStatus(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Lists the servers whose RCON supervisor is connected or connecting. Each SCAN
 * page is read with a single MGET instead of one GET per key.
 */
export async function getRunningServerIds(redis: Pick<Redis, 'scan' | 'mget'>): Promise<string[]> {
  const ids: string[] = [];
  let cursor = '0';
  do {
    const [nextCursor, keys] = await redis.scan(
      cursor,
      'MATCH',
      `${RCON_STATUS_PREFIX}*`,
      'COUNT',
      100,
    );
    cursor = nextCursor;
    if (keys.length === 0) continue;
    const values = await redis.mget(...keys);
    keys.forEach((key, index) => {
      const state = parseRconStatus(values[index] ?? null)?.state;
      if (state === 'connected' || state === 'connecting') {
        ids.push(key.slice(RCON_STATUS_PREFIX.length));
      }
    });
  } while (cursor !== '0');
  return ids;
}

/** Largest name list one `container_stats_batch` call accepts (bridge `runner.MaxBatchContainers`). */
const STATS_BATCH_SIZE = 64;

/**
 * Samples every server's container and appends the result to its
 * `container:metrics:<id>` stream. The containers are sampled with one bridge
 * call (one `docker stats` fork) per {@link STATS_BATCH_SIZE} servers instead
 * of one per server: docker needs about two seconds per call however many
 * containers it covers, so a pass over N servers no longer outlasts the
 * sampling cadence. A failed batch or stream write is logged and skipped.
 */
export async function collectContainerMetrics(
  bridge: Pick<BridgeClient, 'containerStatsBatch'>,
  redis: Pick<Redis, 'xadd' | 'expire' | 'mget'>,
  serverIds: string[],
  log: Logger,
): Promise<void> {
  if (serverIds.length === 0) return;

  // One round trip for every server's tickrate; a failed read only drops tickrate.
  const statuses = await redis
    .mget(...serverIds.map((serverId) => `${RCON_STATUS_PREFIX}${serverId}`))
    .catch(() => serverIds.map(() => null));
  const tickrateByServerId = new Map(
    serverIds.map((serverId, index) => {
      const tickrateRt = parseRconStatus(statuses[index] ?? null)?.tickrate_rt;
      return [serverId, typeof tickrateRt === 'number' ? tickrateRt : undefined];
    }),
  );

  for (let offset = 0; offset < serverIds.length; offset += STATS_BATCH_SIZE) {
    const batchIds = serverIds.slice(offset, offset + STATS_BATCH_SIZE);
    let stats: Awaited<ReturnType<typeof bridge.containerStatsBatch>>['stats'];
    try {
      ({ stats } = await bridge.containerStatsBatch({
        names: batchIds.map((serverId) => `squad-${serverId}`),
      }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log.debug({ err: msg, servers: batchIds.length }, 'container metrics batch failed');
      continue;
    }

    for (const sample of stats) {
      if (!sample.found) continue;
      const serverId = sample.name.slice('squad-'.length);
      try {
        const streamKey = `container:metrics:${serverId}`;
        await redis.xadd(
          streamKey,
          'MAXLEN',
          '~',
          String(CONTAINER_METRICS_MAXLEN),
          '*',
          'v',
          JSON.stringify({
            cpu_percent: sample.cpu_percent,
            mem_bytes: sample.mem_used_bytes,
            mem_limit_bytes: sample.mem_limit_bytes,
            mem_percent: sample.mem_percent,
            pids: sample.pids,
            timestamp: sample.sampled_at,
            tickrate: tickrateByServerId.get(serverId),
          }),
        );
        await redis.expire(streamKey, CONTAINER_METRICS_TTL_SECONDS);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log.debug({ err: msg, serverId }, 'container metrics sample failed');
      }
    }
  }
}

export function runSampler(opts: RunSamplerOpts): () => void {
  const { bridge, redis, log } = opts;
  const intervalMs = opts.intervalMs ?? 15_000;
  let stopped = false;
  let tickCount = 0;
  let tickInFlight = false;

  /**
   * One sampling pass. Ticks never overlap: with a slow bridge a pass can
   * outlast the interval, and stacking passes would multiply concurrent RPCs to
   * the privileged bridge and duplicate stream writes.
   */
  async function tick(): Promise<void> {
    if (stopped || tickInFlight) return;
    tickInFlight = true;
    try {
      await sampleOnce();
    } finally {
      tickInFlight = false;
      opts.onTickSettled?.();
    }
  }

  async function sampleOnce(): Promise<void> {
    tickCount++;
    try {
      const m = await bridge.hostMetrics();
      const v = packHostMetrics(m);
      await redis.xadd(
        HOST_METRICS_STREAM,
        'MAXLEN',
        '~',
        String(HOST_METRICS_MAXLEN),
        '*',
        'v',
        JSON.stringify(v),
      );
      log.debug({ v }, 'metrics sample stored');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log.warn({ err: message }, `metrics sample failed: ${message}`);
    }

    if (opts.checkRedisMemory && tickCount % REDIS_MEMORY_CHECK_EVERY_TICKS === 1) {
      try {
        await opts.checkRedisMemory();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        log.warn({ err: message }, `redis memory check failed: ${message}`);
      }
    }

    // Container metrics every ~30s (every 2nd tick at default 15s interval)
    if (tickCount % 2 === 0) {
      try {
        const serverIds = await getRunningServerIds(redis);
        if (serverIds.length > 0) {
          await collectContainerMetrics(bridge, redis, serverIds, log);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        log.warn({ err: message }, 'container metrics collection failed');
      }
    }
  }

  const timer = setInterval(() => {
    void tick();
  }, intervalMs);
  void tick();

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
