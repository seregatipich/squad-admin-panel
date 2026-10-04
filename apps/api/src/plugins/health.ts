import { servers } from '@squad/db/schema';
import { type HeartbeatPayload, heartbeatKey, MONITORED_WORKERS } from '@squad/shared-config';
import { sql } from 'drizzle-orm';
import fp from 'fastify-plugin';

/** Default upper bound for each `/ready` dependency probe. */
export const READY_CHECK_TIMEOUT_MS = 3_000;

/**
 * Workers that publish a heartbeat but have no compose service, so they are
 * not in `MONITORED_WORKERS` (nothing alerts when they stop) yet still show on
 * `/api/v1/health/workers` while they run.
 */
export const UNMONITORED_WORKER_HEARTBEATS = ['backup', 'stats'] as const;

export interface HealthPluginOptions {
  /** Per-check timeout for `/ready`; defaults to {@link READY_CHECK_TIMEOUT_MS}. */
  readyCheckTimeoutMs?: number;
}

type CheckResult = 'ok' | 'fail';

export default fp<HealthPluginOptions>(async (app, opts) => {
  const readyCheckTimeoutMs = opts.readyCheckTimeoutMs ?? READY_CHECK_TIMEOUT_MS;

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
   */
  async function probeDependencies() {
    const [postgres, redis, bridge] = await Promise.all([
      probe('postgres', async () => {
        await app.db.execute(sql`SELECT 1`);
        return true;
      }),
      probe('redis', async () => (await app.redis.ping()) === 'PONG'),
      probe('bridge', async () => (await app.bridge.ping()).pong === true),
    ]);
    const checks = { postgres, redis, bridge };
    const ok = Object.values(checks).every((v) => v === 'ok');
    return { ok, body: { status: ok ? 'ok' : 'degraded', checks } };
  }

  // Operator-only dependency probe: the reverse proxy never exposes it (#47).
  app.get(
    '/ready',
    { config: { public: true, audit: false }, schema: { hide: true } },
    async (_req, reply) => {
      const { ok, body } = await probeDependencies();
      return reply.code(ok ? 200 : 503).send(body);
    },
  );

  // Authenticated twin of /ready for the dashboard, which cannot reach the
  // proxy-hidden probe. Always 200: a degraded dependency is data, not an error.
  app.get(
    '/api/v1/health/dependencies',
    { config: { permissions: ['host:view'], audit: false } },
    async () => (await probeDependencies()).body,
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
      const serverRows = await app.db.select({ id: servers.id }).from(servers);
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
