import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  analyticsAggregatesSchema,
  computeAnalyticsAggregates,
  POPULAR_LIMIT_DEFAULT,
  POPULAR_LIMIT_MAX,
  resolveWindow,
} from '../lib/analytics-aggregates.js';
import { csvCell } from '../lib/csv.js';
import { readThroughJsonCache } from '../lib/redis-json-cache.js';

const MINUTE_MS = 60_000;
/** How long a panel dashboard payload is served from Redis. */
const DASHBOARD_CACHE_TTL_SECONDS = 60;

const dashboardQuery = z.object({
  server_id: z.guid().optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  format: z.enum(['json', 'csv']).default('json'),
  limit: z.coerce.number().int().min(1).max(POPULAR_LIMIT_MAX).default(POPULAR_LIMIT_DEFAULT),
});

const dashboardResponse = z.object({
  server_id: z.guid().nullable(),
  from: z.string(),
  to: z.string(),
  ...analyticsAggregatesSchema.shape,
});

type DashboardPayload = z.infer<typeof dashboardResponse>;

function toCsv(payload: DashboardPayload): string {
  const lines: string[] = ['section,key,value'];
  const push = (section: string, key: string, value: string | number) => {
    lines.push([csvCell(section), csvCell(key), csvCell(String(value))].join(','));
  };
  push('meta', 'server_id', payload.server_id ?? 'all');
  push('meta', 'from', payload.from);
  push('meta', 'to', payload.to);
  push('summary', 'total_matches', payload.summary.total_matches);
  push('summary', 'total_online_hours', payload.summary.total_online_hours);
  push('summary', 'unique_players', payload.summary.unique_players);
  push('summary', 'avg_match_duration_seconds', payload.summary.avg_match_duration_seconds ?? '');
  for (const entry of payload.peak_by_hour) {
    push('peak_by_hour', String(entry.hour), entry.peak_players);
  }
  push('match_outcome', 'team1', payload.match_outcomes.team1);
  push('match_outcome', 'team2', payload.match_outcomes.team2);
  push('match_outcome', 'draw', payload.match_outcomes.draw);
  push('match_outcome', 'unknown', payload.match_outcomes.unknown);
  push('match_outcome', 'total', payload.match_outcomes.total);
  for (const entry of payload.popular_maps) push('popular_map', entry.map, entry.matches);
  for (const entry of payload.popular_layers) push('popular_layer', entry.layer, entry.matches);
  return `${lines.join('\r\n')}\r\n`;
}

const analyticsRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  fast.get(
    '/api/v1/analytics/dashboard',
    {
      config: { audit: false, permissions: ['server:view'] },
      schema: { querystring: dashboardQuery },
    },
    async (req, reply) => {
      const serverId = req.query.server_id ?? null;
      // An omitted `to` means "now"; floored to the minute so the dashboard's
      // polling lands on one cache entry instead of a new key every call.
      const toRaw =
        req.query.to ?? new Date(Math.floor(Date.now() / MINUTE_MS) * MINUTE_MS).toISOString();
      const { from, to } = resolveWindow(req.query.from, toRaw);
      const fromIso = from.toISOString();
      const toIso = to.toISOString();
      const limit = req.query.limit;

      const aggregates = await readThroughJsonCache(
        app,
        `analytics-dashboard:v1:${serverId ?? 'all'}:${fromIso}:${toIso}:${limit}`,
        DASHBOARD_CACHE_TTL_SECONDS,
        () => computeAnalyticsAggregates(app, { serverId, fromIso, toIso, limit }),
      );

      const payload: DashboardPayload = {
        server_id: serverId,
        from: fromIso,
        to: toIso,
        ...aggregates,
      };

      if (req.query.format === 'csv') {
        void reply.header('content-type', 'text/csv; charset=utf-8');
        void reply.header('content-disposition', 'attachment; filename="analytics-dashboard.csv"');
        return toCsv(payload);
      }

      return payload;
    },
  );
};

export default analyticsRoutes;
