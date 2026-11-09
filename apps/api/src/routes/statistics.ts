import { sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { resolveWindow } from '../lib/analytics-aggregates.js';
import { readThroughJsonCache } from '../lib/redis-json-cache.js';
import {
  buildSeries,
  dayKeysInWindow,
  HOUR_KEYS,
  parseServerFilter,
  type StatisticsPayload,
  toStatisticsCsv,
  utcDayKey,
  WEEKDAY_KEYS,
  weekdayKeyOf,
} from '../lib/statistics.js';

const HOUR_SECONDS = 3600;
/** How long a computed statistics payload is served from Redis. */
const STATISTICS_CACHE_TTL_SECONDS = 60;

const statisticsQuery = z.object({
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  /** CSV of server UUIDs; omitted or empty means "every server". */
  servers: z.string().max(4096).optional(),
  format: z.enum(['json', 'csv']).default('json'),
});

// A type alias, not an interface: `db.execute<T>` constrains T to
// `Record<string, unknown>`, which interfaces do not satisfy implicitly.
type DailyRow = {
  server_id: string;
  day: string;
  avg_online: number;
  peak_online: number;
  avg_queue: number;
  matches: number;
  modes: Record<string, number> | null;
  maps: Record<string, number> | null;
  new_players: number;
  chat_messages: number;
  teamkills: number;
  punishments: number;
  avg_admins: number;
  peak_admins: number;
};

/** Numeric `server_daily_stats` columns charted as per-server daily series; a typo in a metric name fails typecheck. */
type DailyMetric = Exclude<keyof DailyRow, 'server_id' | 'day' | 'modes' | 'maps'>;

/** `${serverId}|${key}` → value, the lookup shape {@link buildSeries} consumes. */
type Grid = Map<string, number>;

function gridKey(serverId: string, key: string): string {
  return `${serverId}|${key}`;
}

function readGrid(grid: Grid): (serverId: string, key: string) => number {
  return (serverId, key) => grid.get(gridKey(serverId, key)) ?? 0;
}

function sortedBreakdown(counts: Map<string, number>): Array<[string, number]> {
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

const statisticsRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  fast.get(
    '/api/v1/statistics',
    {
      config: { permissions: ['events:view'], audit: false },
      schema: { querystring: statisticsQuery },
    },
    async (req, reply) => {
      const { from, to } = resolveWindow(req.query.from, req.query.to);
      const days = dayKeysInWindow(from, to);
      const requested = parseServerFilter(req.query.servers);
      const fromDay = days[0] ?? utcDayKey(from);
      const toDay = days[days.length - 1] ?? fromDay;

      // Whole-day windows share one entry per (days, servers); the hour-of-day
      // sweep behind it is the costly part.
      const payload = await readThroughJsonCache(
        app,
        `statistics:v1:${fromDay}:${toDay}:${[...requested].sort().join(',') || 'all'}`,
        STATISTICS_CACHE_TTL_SECONDS,
        () => computeStatistics(app, { fromDay, toDay, days, requested }),
      );
      const body: StatisticsPayload = {
        from: from.toISOString(),
        to: to.toISOString(),
        ...payload,
      };

      if (req.query.format === 'csv') {
        void reply.header('content-type', 'text/csv; charset=utf-8');
        void reply.header('content-disposition', 'attachment; filename="statistics.csv"');
        return toStatisticsCsv(body);
      }

      return body;
    },
  );
};

async function computeStatistics(
  app: FastifyInstance,
  params: { fromDay: string; toDay: string; days: string[]; requested: string[] },
): Promise<Omit<StatisticsPayload, 'from' | 'to'>> {
  const { fromDay, toDay, days, requested } = params;
  // Server id lists travel as a comma-joined string: drizzle's `sql` template
  // flattens a JS array into adjacent chunks rather than binding one array
  // parameter, which produces invalid SQL.
  const filter = requested.length > 0 ? requested.join(',') : null;

  const serverRows = await app.db.execute<{ id: string; display_name: string }>(sql`
    SELECT s.id, s.display_name
    FROM servers s
    WHERE s.deleted_at IS NULL
      AND (${filter}::text IS NULL OR s.id = ANY(string_to_array(${filter}::text, ',')::uuid[]))
    ORDER BY s.display_name ASC, s.id ASC
  `);

  const serverIds = serverRows.map((row) => row.id);
  const serverIdCsv = serverIds.join(',');
  const servers = serverRows.map((row) => ({
    server_id: row.id,
    display_name: row.display_name,
  }));

  const dailyRows =
    serverIds.length === 0
      ? []
      : await app.db.execute<DailyRow>(sql`
          SELECT server_id, day::text AS day, avg_online, peak_online, avg_queue, matches,
                 modes, maps, new_players, chat_messages, teamkills, punishments,
                 avg_admins, peak_admins
          FROM server_daily_stats
          WHERE day >= ${fromDay}::date AND day <= ${toDay}::date
            AND server_id = ANY(string_to_array(${serverIdCsv}::text, ',')::uuid[])
        `);

  const grids: Record<DailyMetric, Grid> = {
    avg_online: new Map(),
    peak_online: new Map(),
    avg_queue: new Map(),
    matches: new Map(),
    new_players: new Map(),
    chat_messages: new Map(),
    teamkills: new Map(),
    punishments: new Map(),
    avg_admins: new Map(),
    peak_admins: new Map(),
  };
  const weekdaySums = new Map<string, { sum: number; days: number }>();
  const modeCounts = new Map<string, number>();
  const mapCounts = new Map<string, number>();

  for (const row of dailyRows) {
    const cell = gridKey(row.server_id, row.day);
    grids.avg_online.set(cell, Number(row.avg_online));
    grids.peak_online.set(cell, Number(row.peak_online));
    grids.avg_queue.set(cell, Number(row.avg_queue));
    grids.matches.set(cell, Number(row.matches));
    grids.new_players.set(cell, Number(row.new_players));
    grids.chat_messages.set(cell, Number(row.chat_messages));
    grids.teamkills.set(cell, Number(row.teamkills));
    grids.punishments.set(cell, Number(row.punishments));
    grids.avg_admins.set(cell, Number(row.avg_admins));
    grids.peak_admins.set(cell, Number(row.peak_admins));

    const weekdayCell = gridKey(row.server_id, weekdayKeyOf(row.day));
    const bucket = weekdaySums.get(weekdayCell) ?? { sum: 0, days: 0 };
    bucket.sum += Number(row.avg_online);
    bucket.days += 1;
    weekdaySums.set(weekdayCell, bucket);

    for (const [mode, count] of Object.entries(row.modes ?? {})) {
      modeCounts.set(mode, (modeCounts.get(mode) ?? 0) + Number(count));
    }
    for (const [map, count] of Object.entries(row.maps ?? {})) {
      mapCounts.set(map, (mapCounts.get(map) ?? 0) + Number(count));
    }
  }

  // Hour-of-day has no daily-row representation, so it is computed live over the
  // window's sessions — a single pass bounded by the window, not AN-1's per-tick
  // correlated subquery. Like `recomputeServerDailyStats`, every connected mode
  // (online, boost, seed) counts as online; only queue time is left out.
  const hourRows =
    serverIds.length === 0
      ? []
      : await app.db.execute<{ server_id: string; hour: number; seconds: number | string }>(sql`
          SELECT seg.server_id,
                 (seg.hour_number % 24)::int AS hour,
                 SUM(seg.seconds)::bigint AS seconds
          FROM (
            SELECT ps.server_id,
                   gh.hour_number,
                   GREATEST(
                     0,
                     FLOOR(
                       LEAST(
                         EXTRACT(EPOCH FROM COALESCE(ps.disconnected_at, now())),
                         (gh.hour_number + 1) * ${HOUR_SECONDS}
                       )
                       - GREATEST(
                         EXTRACT(EPOCH FROM ps.connected_at),
                         gh.hour_number * ${HOUR_SECONDS}
                       )
                     )
                   )::bigint AS seconds
            FROM player_sessions ps
            -- Hours are clipped to the window up front: an old or stuck-open
            -- session yields at most the window's hours, not one row per hour
            -- of its whole lifetime (#354).
            CROSS JOIN LATERAL generate_series(
              GREATEST(
                FLOOR(EXTRACT(EPOCH FROM ps.connected_at) / ${HOUR_SECONDS})::bigint,
                FLOOR(EXTRACT(EPOCH FROM (${fromDay}::date::timestamp AT TIME ZONE 'UTC')) / ${HOUR_SECONDS})::bigint
              ),
              LEAST(
                FLOOR(EXTRACT(EPOCH FROM COALESCE(ps.disconnected_at, now())) / ${HOUR_SECONDS})::bigint,
                FLOOR(EXTRACT(EPOCH FROM ((${toDay}::date + 1)::timestamp AT TIME ZONE 'UTC')) / ${HOUR_SECONDS})::bigint - 1
              )
            ) AS gh(hour_number)
            WHERE ps.mode <> 'queue'
              AND ps.server_id = ANY(string_to_array(${serverIdCsv}::text, ',')::uuid[])
              AND ps.connected_at < ((${toDay}::date + 1)::timestamp AT TIME ZONE 'UTC')
              -- Split rather than COALESCE(disconnected_at, now()) so closed
              -- sessions come from player_sessions_server_disconnected_idx and
              -- open ones from player_sessions_open_idx, instead of every
              -- session a server ever had.
              AND (
                ps.disconnected_at > (${fromDay}::date::timestamp AT TIME ZONE 'UTC')
                OR (ps.disconnected_at IS NULL AND now() > (${fromDay}::date::timestamp AT TIME ZONE 'UTC'))
              )
          ) seg
          WHERE seg.seconds > 0
          GROUP BY seg.server_id, hour
        `);

  const hourGrid: Grid = new Map();
  const hourDenominator = Math.max(1, days.length) * HOUR_SECONDS;
  for (const row of hourRows) {
    const key = String(Number(row.hour)).padStart(2, '0');
    hourGrid.set(gridKey(row.server_id, key), Number(row.seconds) / hourDenominator);
  }

  const daily = (metric: DailyMetric) => buildSeries(days, serverIds, readGrid(grids[metric]));

  return {
    days,
    servers,
    population: {
      avg_online: daily('avg_online'),
      peak_online: daily('peak_online'),
      avg_queue: daily('avg_queue'),
      by_hour: buildSeries(HOUR_KEYS, serverIds, readGrid(hourGrid)),
      by_weekday: buildSeries(WEEKDAY_KEYS, serverIds, (serverId, key) => {
        const bucket = weekdaySums.get(gridKey(serverId, key));
        return bucket && bucket.days > 0 ? bucket.sum / bucket.days : 0;
      }),
    },
    matches: {
      by_day: daily('matches'),
      modes: sortedBreakdown(modeCounts).map(([mode, matches]) => ({ mode, matches })),
      maps: sortedBreakdown(mapCounts).map(([map, matches]) => ({ map, matches })),
    },
    community: {
      new_players: daily('new_players'),
      chat_messages: daily('chat_messages'),
      teamkills: daily('teamkills'),
    },
    moderation: {
      punishments: daily('punishments'),
      avg_admins: daily('avg_admins'),
      peak_admins: daily('peak_admins'),
    },
  };
}

export default statisticsRoutes;
