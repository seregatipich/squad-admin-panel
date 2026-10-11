import { servers } from '@squad/db/schema';
import { type HeartbeatPayload, heartbeatKey, MONITORED_WORKERS } from '@squad/shared-config';
import { isNull, sql } from 'drizzle-orm';
import fp from 'fastify-plugin';

/** Default upper bound for each `/ready` dependency probe. */
const READY_CHECK_TIMEOUT_MS = 1_000;

/**
 * How long a `/ready` verdict is reused. The reverse proxy, the deploy gate
 * and the dashboard all poll it, so the probes run at most once per window.
 */
const READY_CACHE_TTL_MS = 2_000;

/**
 * Workers that publish a heartbeat but have no compose service, so they are
 * not in `MONITORED_WORKERS` (nothing alerts when they stop) yet still show on
 * `/api/v1/health/workers` while they run.
 */
export const UNMONITORED_WORKER_HEARTBEATS = ['backup', 'stats'] as const;

interface HealthPluginOptions {
  /** Per-check timeout for `/ready`; defaults to {@link READY_CHECK_TIMEOUT_MS}. */
  readyCheckTimeoutMs?: number;
  /** How long a `/ready` verdict is reused; defaults to {@link READY_CACHE_TTL_MS}. */
  readyCacheTtlMs?: number;
}

/** `ok`: all up. `degraded`: only the bridge is down. `unavailable`: Postgres or Redis is down. */
type ReadyStatus = 'ok' | 'degraded' | 'unavailable';

interface ReadyVerdict {
  /** False only when a hard dependency (Postgres, Redis) failed. */
  ready: boolean;
  body: { status: ReadyStatus; checks: Record<'postgres' | 'redis' | 'bridge', CheckResult> };
}

type CheckResult = 'ok' | 'fail';

export default fp<HealthPluginOptions>(async (app, opts) => {
  const readyCheckTimeoutMs = opts.readyCheckTimeoutMs ?? READY_CHECK_TIMEOUT_MS;
  const readyCacheTtlMs = opts.readyCacheTtlMs ?? READY_CACHE_TTL_MS;

  /**
   * Runs one dependency probe bounded by the timeout. `/ready` is public, so
   * the caller only learns `ok`/`fail`; the reason (connection errors, the
   * bridge socket path, …) goes to the log, never into the response (#70).
   */
  const probe = async (name: string, check: () => Promise<boolean>): Promise<CheckResult> => {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`timed out after ${readyCheckTimeoutMs}ms`)),
        readyCheckTimeoutMs,
      );
    });
    try {
      if (await Promise.race([check(), timeout])) return 'ok';
      app.log.warn({ check: name }, 'readiness check returned an unhealthy answer');
      return 'fail';
    } catch (err) {
      app.log.warn({ check: name, err: (err as Error).message }, 'readiness check failed');
      return 'fail';
    } finally {
      clearTimeout(timer);
    }
  };

  app.get(
    '/health',
    { config: { public: true, audit: false }, schema: { hide: true } },
    async () => ({
      status: 'ok',
      uptime_s: process.uptime(),
      version: process.env.APP_VERSION ?? 'dev',
    }),
  );

  /**
   * Probes Postgres, Redis and the bridge. Reports only ok/fail per check; the
   * reason for a failure goes to the log, never to the caller (#47).
   *
   * The panel needs Postgres and Redis for every request, so their failure
   * makes it unavailable. The bridge is only used by host-level operations
   * (server install/start/stop, backups, config writes); logins, reads and the
   * dashboard work without it, so a bridge failure is `degraded`, not unready.
   */
  async function probeDependencies(): Promise<ReadyVerdict> {
    const [postgres, redis, bridge] = await Promise.all([
      probe('postgres', async () => {
        await app.db.execute(sql`SELECT 1`);
        return true;
      }),
      probe('redis', async () => (await app.redis.ping()) === 'PONG'),
      probe('bridge', async () => (await app.bridge.ping()).pong === true),
    ]);
    const ready = postgres === 'ok' && redis === 'ok';
    const status: ReadyStatus = !ready ? 'unavailable' : bridge === 'ok' ? 'ok' : 'degraded';
    return { ready, body: { status, checks: { postgres, redis, bridge } } };
  }

  // Verdict reuse: concurrent callers share one in-flight probe round and the
  // result is kept for readyCacheTtlMs, so polling cannot load the dependencies.
  let cached: { verdict: Promise<ReadyVerdict>; expiresAt: number } | undefined;
  function readDependencies(): Promise<ReadyVerdict> {
    if (cached && Date.now() < cached.expiresAt) return cached.verdict;
    const verdict = probeDependencies();
    cached = { verdict, expiresAt: Date.now() + readyCacheTtlMs };
    return verdict;
  }

  // Dependency probe for the reverse proxy's upstream health check and the
  // deploy gate. The proxy never exposes it to clients (#47). 200 while
  // Postgres and Redis answer (even with the bridge down), 503 otherwise.
  app.get(
    '/ready',
    { config: { public: true, audit: false }, schema: { hide: true } },
    async (_req, reply) => {
      const { ready, body } = await readDependencies();
      return reply.code(ready ? 200 : 503).send(body);
    },
  );

  // Authenticated twin of /ready for the dashboard, which cannot reach the
  // proxy-hidden probe. Always 200: a degraded dependency is data, not an error.
  app.get(
    '/api/v1/health/dependencies',
    { config: { permissions: ['host:view'], audit: false } },
    async () => (await readDependencies()).body,
  );

  app.get(
    '/api/v1/health/workers',
    { config: { permissions: ['host:view'], audit: false } },
    async () => {
      // The dashboard polls this every 4 s to show live/dead state per worker.
      // Keys expire after HEARTBEAT_TTL_SECONDS without a refresh, so a dead
      // worker drops off. The heartbeat names are known up front, so one MGET
      // replaces a SCAN of the whole keyspace plus a GET per key. Each
      // server's RNSquadJS sidecar publishes `rnsquadjs:<server id>`
      // (docker/rnsquadjs/plugins/panelBridge/src/heartbeat.ts).
      const serverRows = await app.db
        .select({ id: servers.id })
        .from(servers)
        .where(isNull(servers.deletedAt));
      const names = [
        ...MONITORED_WORKERS,
        ...UNMONITORED_WORKER_HEARTBEATS,
        ...serverRows.map((row) => `rnsquadjs:${row.id}`),
      ];
      const values = await app.redis.mget(names.map(heartbeatKey));

      const now = Date.now();
      const workers = values.map((raw) => {
        if (!raw) return null;
        try {
          const hb = JSON.parse(raw) as HeartbeatPayload;
          const ageMs = now - new Date(hb.ts).getTime();
          return { ...hb, age_ms: ageMs };
        } catch {
          return null;
        }
      });
      const items = workers
        .filter((w): w is HeartbeatPayload & { age_ms: number } => w !== null)
        .sort((a, b) => a.name.localeCompare(b.name));
      return { items, total: items.length };
    },
  );

  app.get(
    '/api/v1/health/reconciler',
    { config: { permissions: ['host:view'], audit: false } },
    async () => {
      const stats = await app.statusReconciler.stats();
      return {
        ...stats,
        // Convenience flag the UI can poll: green when the loop is alive
        // (last tick within 3 intervals) AND no rows are stuck.
        healthy:
          stats.last_tick_at != null &&
          Date.now() - new Date(stats.last_tick_at).getTime() < 12_000 &&
          stats.consecutive_tick_errors === 0 &&
          stats.stuck_servers.length === 0,
      };
    },
  );
});
