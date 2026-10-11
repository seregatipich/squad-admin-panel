/// <reference types="node" />
/**
 * Shared worker-heartbeat contract.
 *
 * Every long-running worker SHOULD call `startHeartbeat(redis, name)` on
 * startup. The helper writes `worker:heartbeat:{name}` to Redis every
 * {@link HEARTBEAT_INTERVAL_MS} ms with a TTL of {@link HEARTBEAT_TTL_SECONDS}.
 *
 * A missing key means the worker has been dead for at least the TTL.
 * A key older than `2 × interval` but still present means the worker is
 * alive but behind (very slow tick, GC pause). The API surfaces both
 * signals on `/api/v1/health/workers`.
 */
export const HEARTBEAT_INTERVAL_MS = 5_000;
export const HEARTBEAT_TTL_SECONDS = 30;
export const HEARTBEAT_PREFIX = 'worker:heartbeat:';

/**
 * Heartbeat names of the workers every deployment runs — one per `worker-*`
 * service in `docker/compose.yml` (a test in `apps/api` keeps the two in
 * sync). The API's heartbeat watch reports `worker.heartbeat_lost` when one
 * of them stops publishing. `backup` and `stats` have no compose service and
 * are therefore not watched.
 */
export const MONITORED_WORKERS = [
  'audit-archiver',
  'automation',
  'ban-sync',
  'clan-guard',
  'clan-priority-expirer',
  'config-sync',
  'diag-flush',
  'discord',
  'event-partition',
  'leaderboard-aggregator',
  'log-ingest',
  'media-publisher',
  'metrics-sampler',
  'presence-daily',
  'rcon',
  'role-expirer',
  'scheduler',
  'seed-reward',
  'steam-refresh',
] as const;

export type MonitoredWorker = (typeof MONITORED_WORKERS)[number];

export interface HeartbeatPayload {
  name: string;
  ts: string;
  pid: number;
  hostname?: string;
  version?: string;
  started_at: string;
  status?: string;
}

export function heartbeatKey(name: string): string {
  return HEARTBEAT_PREFIX + name;
}

/**
 * Shape of the minimal Redis interface the heartbeat helper needs. Real
 * ioredis clients satisfy it; tests can pass a mock.
 */
export interface HeartbeatRedis {
  set(key: string, value: string, mode: 'EX', ttl: number): Promise<unknown>;
}

export interface StartHeartbeatOptions {
  redis: HeartbeatRedis;
  name: string;
  intervalMs?: number;
  ttlSeconds?: number;
  version?: string;
  onError?: (err: Error) => void;
  /** Returns a short ad-hoc status string published alongside each heartbeat. */
  statusFn?: () => string | undefined;
  /**
   * Gate evaluated before every beat; a beat is skipped while it returns
   * `false`. A worker whose work loop is stuck uses it to let the key age out
   * (`ts` older than `2 × interval`, then missing after the TTL) instead of
   * reporting healthy. Defaults to always publishing.
   */
  shouldPublish?: () => boolean;
}

/**
 * Kick off a periodic heartbeat. Returns a function that stops publishing.
 * Safe to call multiple times with different names.
 */
export function startHeartbeat(opts: StartHeartbeatOptions): () => void {
  const interval = opts.intervalMs ?? HEARTBEAT_INTERVAL_MS;
  const ttl = opts.ttlSeconds ?? HEARTBEAT_TTL_SECONDS;
  const started = new Date().toISOString();

  const publish = async () => {
    try {
      if (opts.shouldPublish && !opts.shouldPublish()) return;
      const payload: HeartbeatPayload = {
        name: opts.name,
        ts: new Date().toISOString(),
        pid: process.pid,
        hostname: process.env.HOSTNAME,
        version: opts.version,
        started_at: started,
        status: opts.statusFn?.(),
      };
      await opts.redis.set(heartbeatKey(opts.name), JSON.stringify(payload), 'EX', ttl);
    } catch (err) {
      opts.onError?.(err as Error);
    }
  };

  // publish immediately so the UI isn't blind for the first tick
  void publish();
  const handle = setInterval(() => {
    void publish();
  }, interval);
  return () => {
    clearInterval(handle);
  };
}

/*
 * Progress gate. A heartbeat timer runs independently of the work loop, so a
 * wedged loop (a tick awaiting a call that never settles) keeps refreshing the
 * key and `worker.heartbeat_lost` never fires. A worker marks progress each
 * time its loop completes an iteration and hands `ProgressGate.shouldPublish`
 * to `startHeartbeat`: once no iteration has completed for `staleAfterMs`,
 * beats stop, the key ages out and the API reports the worker as behind, then
 * lost. `runWorker` in `@squad/worker-kit` applies the same rule per pass;
 * workers with their own `main()` use this gate instead.
 */

/** Default allowance for one iteration: matches the 10 min statement timeout of worker sessions. */
export const DEFAULT_ITERATION_ALLOWANCE_MS = 10 * 60 * 1000;

/** How many missed intervals {@link tickStaleAfterMs} tolerates on top of the allowance. */
const STALE_AFTER_INTERVALS = 3;

/** Handle returned by {@link createProgressGate}. */
export interface ProgressGate {
  /** Records that the work loop completed an iteration just now. */
  markProgress: () => void;
  /** `true` when no iteration completed within the gate's `staleAfterMs`. */
  isStale: () => boolean;
  /** Gate for `startHeartbeat`'s `shouldPublish`: `false` while the loop is stale. */
  shouldPublish: () => boolean;
}

/** Options for {@link createProgressGate}. */
export interface ProgressGateOptions {
  /** Longest silence, in milliseconds, before the loop counts as stuck. */
  staleAfterMs: number;
  /** Clock in milliseconds; injectable for tests. Defaults to `Date.now`. */
  now?: () => number;
}

/**
 * How long a loop that runs every `intervalMs` may stay silent before it is
 * considered stuck: three intervals plus `allowanceMs` for one slow iteration,
 * so a pass that is merely slow is not reported stale.
 *
 * @param intervalMs - Pause or period between iterations.
 * @param allowanceMs - Longest legitimate duration of one iteration.
 */
export function tickStaleAfterMs(
  intervalMs: number,
  allowanceMs: number = DEFAULT_ITERATION_ALLOWANCE_MS,
): number {
  return intervalMs * STALE_AFTER_INTERVALS + allowanceMs;
}

/**
 * Creates a gate that starts fresh (the startup phase gets one full
 * `staleAfterMs`) and goes stale when {@link ProgressGate.markProgress} is not
 * called for `staleAfterMs`. A later `markProgress` makes it fresh again, so a
 * loop that recovers resumes publishing on its own.
 *
 * @param options - See {@link ProgressGateOptions}.
 */
export function createProgressGate(options: ProgressGateOptions): ProgressGate {
  const now = options.now ?? Date.now;
  let lastProgressAt = now();
  const isStale = () => now() - lastProgressAt > options.staleAfterMs;
  return {
    markProgress: () => {
      lastProgressAt = now();
    },
    isStale,
    shouldPublish: () => !isStale(),
  };
}

/**
 * Combines the gates of several independent loops of one worker into a single
 * `shouldPublish` for `startHeartbeat`: the worker publishes only while every
 * loop is making progress, so one wedged loop is enough to let the key age out.
 *
 * @param gates - One gate per loop whose stall should count as the worker being stuck.
 */
export function allProgressing(gates: readonly ProgressGate[]): () => boolean {
  return () => gates.every((gate) => gate.shouldPublish());
}
