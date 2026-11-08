import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

const DEFAULT_WINDOW_DAYS = 7;
/** Hard cap (in days) on the `from`..`to` span any caller may request. */
export const MAX_WINDOW_DAYS = 92;
export const POPULAR_LIMIT_DEFAULT = 10;
/** Hard cap on the `limit` query parameter for popular-maps/popular-layers. */
export const POPULAR_LIMIT_MAX = 50;
const DAY_MS = 86_400_000;

const peakEntrySchema = z.object({ hour: z.number().int(), peak_players: z.number().int() });
const popularMapSchema = z.object({ map: z.string(), matches: z.number().int() });
const popularLayerSchema = z.object({ layer: z.string(), matches: z.number().int() });

/** Zod schema for the aggregate block shared by every analytics surface (panel dashboard and the public stats portal). */
export const analyticsAggregatesSchema = z.object({
  summary: z.object({
    total_matches: z.number().int(),
    total_online_hours: z.number(),
    unique_players: z.number().int(),
    avg_match_duration_seconds: z.number().nullable(),
  }),
  peak_by_hour: z.array(peakEntrySchema),
  match_outcomes: z.object({
    team1: z.number().int(),
    team2: z.number().int(),
    draw: z.number().int(),
    unknown: z.number().int(),
    total: z.number().int(),
  }),
  popular_maps: z.array(popularMapSchema),
  popular_layers: z.array(popularLayerSchema),
});

export type AnalyticsAggregates = z.infer<typeof analyticsAggregatesSchema>;

export interface ResolvedWindow {
  from: Date;
  to: Date;
}

export interface WindowBounds {
  defaultDays: number;
  maxDays: number;
}

/**
 * Resolves a `from`/`to` analytics window from optional ISO datetime strings,
 * defaulting to the last `bounds.defaultDays` days and clamping the span to
 * `bounds.maxDays` — by default {@link DEFAULT_WINDOW_DAYS} and
 * {@link MAX_WINDOW_DAYS}; report analytics passes its own wider bounds.
 */
export function resolveWindow(
  fromRaw?: string,
  toRaw?: string,
  bounds: WindowBounds = { defaultDays: DEFAULT_WINDOW_DAYS, maxDays: MAX_WINDOW_DAYS },
): ResolvedWindow {
  const to = toRaw ? new Date(toRaw) : new Date();
  const from = fromRaw ? new Date(fromRaw) : new Date(to.getTime() - bounds.defaultDays * DAY_MS);
  const span = to.getTime() - from.getTime();
  if (span < 0) return { from: to, to };
  if (span > bounds.maxDays * DAY_MS) {
    return { from: new Date(to.getTime() - bounds.maxDays * DAY_MS), to };
  }
  return { from, to };
}

/**
 * Computes the peak-by-hour, match-outcome, and popular-map/layer aggregates
 * for a window, optionally scoped to a single server. Shared by the
 * auth-gated `/api/v1/analytics/dashboard` route and the public,
 * PII-free `/api/v1/public/stats` route.
 */
export async function computeAnalyticsAggregates(
  app: FastifyInstance,
  params: { serverId: string | null; fromIso: string; toIso: string; limit: number },
): Promise<AnalyticsAggregates> {
  const { serverId, fromIso, toIso, limit } = params;

  const matchFilter = sql`m.started_at >= ${fromIso}::timestamptz
        AND m.started_at < ${toIso}::timestamptz
        AND (${serverId}::uuid IS NULL OR m.server_id = ${serverId}::uuid)`;

  // The six aggregates are independent reads, so they run concurrently: the
  // request costs the slowest of them (the peak-hour sweep), not their sum.
  const summaryQuery = app.db.execute<{
    total_matches: number;
    avg_duration: number | null;
  }>(sql`
        SELECT count(*)::int AS total_matches,
               avg(m.duration_seconds)::float8 AS avg_duration
        FROM matches m
        WHERE ${matchFilter}
      `);

  // `sum(...)::bigint` arrives as a decimal string (postgres-js keeps int8
  // precision), hence the Number() conversion below.
  const presenceQuery = app.db.execute<{
    online_seconds: string;
    unique_players: number;
  }>(sql`
        SELECT COALESCE(sum(p.online_seconds), 0)::bigint AS online_seconds,
               count(DISTINCT p.player_id)::int AS unique_players
        FROM player_daily_presence p
        WHERE p.day >= ${fromIso}::date
          AND p.day <= ${toIso}::date
          AND (${serverId}::uuid IS NULL OR p.server_id = ${serverId}::uuid)
      `);

  const outcomeQuery = app.db.execute<{ winner: string | null; count: number }>(sql`
        SELECT m.winner AS winner, count(*)::int AS count
        FROM matches m
        WHERE ${matchFilter}
        GROUP BY m.winner
      `);

  const mapQuery = app.db.execute<{ map: string; matches: number }>(sql`
        SELECT m.map AS map, count(*)::int AS matches
        FROM matches m
        WHERE ${matchFilter} AND m.map IS NOT NULL
        GROUP BY m.map
        ORDER BY matches DESC, m.map ASC
        LIMIT ${limit}
      `);

  const layerQuery = app.db.execute<{ layer: string; matches: number }>(sql`
        SELECT m.layer AS layer, count(*)::int AS matches
        FROM matches m
        WHERE ${matchFilter} AND m.layer IS NOT NULL
        GROUP BY m.layer
        ORDER BY matches DESC, m.layer ASC
        LIMIT ${limit}
      `);

  // Peak concurrent players per hour-of-day, sampled at every whole UTC hour ("tick") in the
  // window: a session is concurrent at tick t when connected_at <= t AND (disconnected_at IS NULL OR
  // disconnected_at > t).
  //
  // Computed as a sweep line in ONE pass over player_sessions: each session overlapping the window
  // emits +1 at the first tick at/after it connected and -1 at the first tick at/after it
  // disconnected (never before it connected, so corrupt rows net to zero); the running sum over the
  // ticks is the concurrent count. A per-tick correlated subquery would re-scan the whole history
  // ~2 200 times for a 92-day window and let the anonymous public stats route pin Postgres.
  const peakQuery = app.db.execute<{ hour: number; peak: number }>(sql`
        WITH bounds AS (
          SELECT date_trunc('hour', ${fromIso}::timestamptz AT TIME ZONE 'UTC') AS first_tick,
                 ${toIso}::timestamptz AT TIME ZONE 'UTC' AS last_wall
        ),
        ticks AS (
          SELECT gs AS wall
          FROM bounds b, generate_series(b.first_tick, b.last_wall, interval '1 hour') AS gs
        ),
        deltas AS (
          SELECT greatest(
                   date_trunc('hour', ev.at_wall)
                     + CASE WHEN ev.at_wall > date_trunc('hour', ev.at_wall)
                            THEN interval '1 hour' ELSE interval '0' END,
                   b.first_tick
                 ) AS wall,
                 sum(ev.delta) AS delta
          FROM bounds b
          JOIN player_sessions s
            ON s.connected_at <= ${toIso}::timestamptz
           AND (s.disconnected_at IS NULL OR s.disconnected_at > (b.first_tick AT TIME ZONE 'UTC'))
          CROSS JOIN LATERAL (
            VALUES
              (s.connected_at AT TIME ZONE 'UTC', 1),
              (
                CASE WHEN s.disconnected_at IS NULL THEN NULL
                     ELSE greatest(s.connected_at, s.disconnected_at) AT TIME ZONE 'UTC' END,
                -1
              )
          ) AS ev(at_wall, delta)
          WHERE ev.at_wall IS NOT NULL
            AND (${serverId}::uuid IS NULL OR s.server_id = ${serverId}::uuid)
          GROUP BY 1
        ),
        samples AS (
          SELECT t.wall,
                 sum(COALESCE(d.delta, 0)) OVER (ORDER BY t.wall) AS concurrent
          FROM ticks t
          LEFT JOIN deltas d ON d.wall = t.wall
        )
        SELECT extract(hour FROM wall)::int AS hour, max(concurrent)::int AS peak
        FROM samples
        GROUP BY 1
      `);
  const [summaryRows, presenceRows, outcomeRows, mapRows, layerRows, peakRows] = await Promise.all([
    summaryQuery,
    presenceQuery,
    outcomeQuery,
    mapQuery,
    layerQuery,
    peakQuery,
  ]);
  const summaryRow = summaryRows[0];
  const presenceRow = presenceRows[0];

  const outcomes = { team1: 0, team2: 0, draw: 0, unknown: 0, total: 0 };
  for (const row of outcomeRows) {
    const count = Number(row.count);
    outcomes.total += count;
    if (row.winner === 'team1') outcomes.team1 += count;
    else if (row.winner === 'team2') outcomes.team2 += count;
    else if (row.winner === 'draw') outcomes.draw += count;
    else outcomes.unknown += count;
  }

  const peakByHourMap = new Map<number, number>();
  for (const row of peakRows) {
    peakByHourMap.set(Number(row.hour), Number(row.peak));
  }
  const peakByHour = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    peak_players: peakByHourMap.get(hour) ?? 0,
  }));

  const onlineSeconds = Number(presenceRow?.online_seconds ?? 0);
  return {
    summary: {
      total_matches: Number(summaryRow?.total_matches ?? 0),
      total_online_hours: Math.round((onlineSeconds / 3600) * 100) / 100,
      unique_players: Number(presenceRow?.unique_players ?? 0),
      avg_match_duration_seconds:
        summaryRow?.avg_duration == null ? null : Math.round(Number(summaryRow.avg_duration)),
    },
    peak_by_hour: peakByHour,
    match_outcomes: outcomes,
    popular_maps: mapRows.map((row) => ({
      map: row.map,
      matches: Number(row.matches),
    })),
    popular_layers: layerRows.map((row) => ({ layer: row.layer, matches: Number(row.matches) })),
  };
}
