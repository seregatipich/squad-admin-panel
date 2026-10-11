import { HOST_METRICS_STREAM } from '@squad/shared-config';
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';

/**
 * Query-string boolean: only `true`/`1` and `false`/`0` are accepted.
 * `z.coerce.boolean()` would turn the string `'false'` into `true`.
 */
const queryBoolean = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

const hostMetricsSample = z.array(z.number());

/** Parsed host metrics samples: timestamps (ms) and the packed sample arrays, index-aligned. */
interface HostMetricsHistory {
  ts: number[];
  v: number[][];
}

/** Longest a parsed history window is reused (see the cache in the route plugin). */
const HISTORY_CACHE_MS = 15_000;
/** Distinct `seconds` windows kept parsed at once. */
const HISTORY_CACHE_MAX_ENTRIES = 16;

/** Reads the host metrics samples of the last `seconds` seconds and parses them. */
async function readHostMetricsHistory(
  redis: Pick<FastifyInstance['redis'], 'xrange'>,
  seconds: number,
): Promise<HostMetricsHistory> {
  const minId = `${Date.now() - seconds * 1000}-0`;
  const items = (await redis.xrange(HOST_METRICS_STREAM, minId, '+')) as Array<[string, string[]]>;
  const ts: number[] = [];
  const v: number[][] = [];
  for (const [id, fields] of items) {
    const idMs = Number.parseInt(id.split('-')[0] ?? '0', 10);
    const obj: Record<string, string> = {};
    for (let i = 0; i < fields.length; i += 2) obj[fields[i] ?? ''] = fields[i + 1] ?? '';
    if (!obj.v) continue;
    let decoded: unknown;
    try {
      decoded = JSON.parse(obj.v);
    } catch {
      continue;
    }
    const sample = hostMetricsSample.safeParse(decoded);
    if (!sample.success) continue;
    v.push(sample.data);
    ts.push(idMs);
  }
  return { ts, v };
}

/** `error` of `GET /api/v1/host/bridge-status` when the bridge ping fails. */
export const BRIDGE_UNREACHABLE = 'bridge_unreachable';

const hostRoutes: FastifyPluginAsync = async (base) => {
  const app = base.withTypeProvider<ZodTypeProvider>();

  app.get(
    '/api/v1/host/info',
    {
      config: { permissions: ['host:view'], audit: false },
    },
    async () => app.bridge.hostInfo(),
  );

  app.get(
    '/api/v1/host/metrics',
    {
      config: { permissions: ['host:metrics'], audit: false },
    },
    async () => app.bridge.hostMetrics(),
  );

  app.get(
    '/api/v1/host/disk-usage',
    {
      config: { permissions: ['host:view'], audit: false },
      schema: {
        querystring: z.object({
          refresh: queryBoolean.optional(),
        }),
      },
    },
    async (req) => {
      const { refresh } = req.query;
      const usage = await app.bridge.panelDiskUsage(refresh ? { force: true } : undefined);
      const hasCapacity = usage.host_total_bytes > 0;
      const panelPct = hasCapacity ? (usage.total_panel_bytes / usage.host_total_bytes) * 100 : 0;
      const usedPct = hasCapacity ? (usage.host_used_bytes / usage.host_total_bytes) * 100 : 0;
      return { ...usage, panel_pct: panelPct, other_pct: Math.max(0, usedPct - panelPct) };
    },
  );

  /**
   * Bridge reachability for the dashboard. A failed ping answers the stable
   * code {@link BRIDGE_UNREACHABLE} and logs the cause: the raw error text
   * (socket path, Node errno) is not shown to every `host:view` holder, the
   * same rule `/ready` follows (`plugins/health.ts`).
   */
  app.get(
    '/api/v1/host/bridge-status',
    {
      config: { permissions: ['host:view'], audit: false },
    },
    async (req) => {
      try {
        const start = Date.now();
        const res = await app.bridge.ping();
        return {
          connected: true,
          version: res.version,
          hostname: res.hostname,
          round_trip_ms: Date.now() - start,
        };
      } catch (err) {
        req.log.warn({ err: (err as Error).message }, 'bridge-status ping failed');
        return {
          connected: false,
          error: BRIDGE_UNREACHABLE,
        };
      }
    },
  );
  // The history is up to 5,760 stream entries (24 h) that each request used to
  // read and JSON.parse. The sampler appends one entry per tick, so a parsed
  // window stays valid until a new entry lands; the age cap keeps the window's
  // start from drifting more than HISTORY_CACHE_MS. Keyed by the requested
  // window, capped in size, and shared by concurrent requests.
  const historyCache = new Map<
    number,
    { lastId: string | null; cachedAt: number; result: Promise<HostMetricsHistory> }
  >();

  app.get(
    '/api/v1/host/metrics/history',
    {
      config: { permissions: ['host:metrics'], audit: false },
      schema: {
        querystring: z.object({
          seconds: z.coerce.number().int().min(1).max(86_400).default(86_400),
        }),
      },
    },
    async (req) => {
      const { seconds } = req.query;
      const [latest] = (await app.redis.xrevrange(
        HOST_METRICS_STREAM,
        '+',
        '-',
        'COUNT',
        1,
      )) as Array<[string, string[]]>;
      const lastId = latest?.[0] ?? null;
      const cached = historyCache.get(seconds);
      if (cached && cached.lastId === lastId && Date.now() - cached.cachedAt < HISTORY_CACHE_MS) {
        return cached.result;
      }
      const result = readHostMetricsHistory(app.redis, seconds);
      historyCache.delete(seconds);
      if (historyCache.size >= HISTORY_CACHE_MAX_ENTRIES) {
        const oldest = historyCache.keys().next().value;
        if (oldest !== undefined) historyCache.delete(oldest);
      }
      const entry = { lastId, cachedAt: Date.now(), result };
      historyCache.set(seconds, entry);
      // A failed read must not be served again for the rest of the window.
      result.catch(() => {
        if (historyCache.get(seconds) === entry) historyCache.delete(seconds);
      });
      return result;
    },
  );
};

export default hostRoutes;
