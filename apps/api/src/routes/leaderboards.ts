import type { SeasonRow, StatPeriodType } from '@squad/db';
import {
  ALLTIME_PERIOD_START,
  economySettings,
  periodStartFor,
  playerStatPeriods,
  players,
  STAT_PERIOD_TYPES,
  seasons,
} from '@squad/db';
import { normalizePlayerName } from '@squad/shared-config';
import { and, asc, desc, eq, inArray, isNull, or, type SQL, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { calendarDaySchema } from '../lib/calendar-day.js';
import { panelGuard } from '../lib/panel-guard.js';
import { steamId64Equals } from '../lib/player-search.js';
import { containsPattern } from '../lib/sql-like.js';

const METRIC_FIELDS = {
  online: 'onlineSeconds',
  seeding: 'seedingSeconds',
  kills: 'kills',
  deaths: 'deaths',
  teamkills: 'teamkills',
  revives: 'revives',
  kd: 'kdRatio',
  matches: 'matchesPlayed',
  bonus: 'bonusPoints',
  boost: 'boostSeconds',
} as const;

type Metric = keyof typeof METRIC_FIELDS;

const ECONOMY_METRICS = new Set<Metric>(['bonus', 'boost']);
// DOSSIER-4 (#191): combat columns are materialised from match_players by the
// leaderboard recompute, so combat metrics are served for real.
const COMBAT_STATS_AVAILABLE = true;
const CACHE_PREFIX = 'leaderboard:';
const CACHE_TTL_SECONDS = 60;
const MAX_LIMIT = 200;
const JSON_CONTENT_TYPE = 'application/json; charset=utf-8';
const SEARCH_RATE_LIMIT_PER_MINUTE = 60;
// Kept outside `leaderboard:` so the workers' cache invalidation never resets it.
const SEARCH_RATE_LIMIT_PREFIX = 'ratelimit:leaderboard-search:';
const SEARCH_RATE_LIMIT_WINDOW_SECONDS = 60;
/**
 * Upper bound for `offset` and the offset a `page` implies. Far beyond any real
 * leaderboard, and small enough that `(page - 1) * per_page` stays an exact
 * integer and a valid Postgres OFFSET — larger values answer 400, not 500.
 */
const MAX_OFFSET = 1_000_000;
const MAX_PAGE = Math.floor(MAX_OFFSET / MAX_LIMIT) + 1;

const leaderboardsQuery = z.object({
  metric: z.enum([
    'online',
    'seeding',
    'kills',
    'deaths',
    'teamkills',
    'revives',
    'kd',
    'matches',
    'bonus',
    'boost',
  ]),
  period: z.enum(STAT_PERIOD_TYPES).default('alltime'),
  period_start: calendarDaySchema.optional(),
  server_id: z.union([z.literal('all'), z.guid()]).default('all'),
  order: z.enum(['asc', 'desc']).default('desc'),
  search: z.string().trim().min(1).max(64).optional(),
  page: z.coerce.number().int().min(1).max(MAX_PAGE).optional(),
  per_page: z.coerce.number().int().min(1).max(MAX_LIMIT).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(100),
  offset: z.coerce.number().int().min(0).max(MAX_OFFSET).default(0),
});

/**
 * Resolves `period_start` for every period whose window is derivable from the
 * clock. Returns `null` for `season`, whose start is a stored property of the
 * season row and therefore needs a database lookup (LEAD-7, #178).
 */
function resolvePeriodStart(period: StatPeriodType, explicit: string | undefined): string | null {
  if (explicit) return explicit;
  if (period === 'alltime') return ALLTIME_PERIOD_START;
  if (period === 'season') return null;
  return periodStartFor(period, new Date().toISOString().slice(0, 10));
}

interface SeasonMeta {
  id: string;
  name: string;
  starts_at: string;
  ends_at: string;
  status: string;
  finalized: boolean;
}

/**
 * A season's `period_start` is its start day in **UTC**, matching the UTC-day
 * convention the aggregator materialises rows under. Deriving it in JS rather
 * than with `starts_at::date` avoids the session-timezone dependency that cast
 * would introduce.
 */
function seasonPeriodStart(row: Pick<SeasonRow, 'startsAt'>): string {
  return row.startsAt.toISOString().slice(0, 10);
}

function serializeSeason(row: SeasonRow): SeasonMeta {
  return {
    id: row.id,
    name: row.name,
    starts_at: row.startsAt.toISOString(),
    ends_at: row.endsAt.toISOString(),
    status: row.status,
    finalized: row.finalized,
  };
}

/**
 * Substring match on current and historical normalised names (LIKE with the
 * user's `%`/`_` escaped, served by the pg_trgm GIN indexes from migration
 * 0119), plus exact steam_id64 / eos_id matches.
 */
function buildSearchFilter(search: string): SQL {
  const namePattern = containsPattern(normalizePlayerName(search));
  const nameHistoryMatch = sql`EXISTS (
    SELECT 1 FROM player_name_history h
    WHERE h.player_id = ${players.id} AND h.name_normalized LIKE ${namePattern}
  )`;
  const filter = or(
    sql`${players.canonicalNameNormalized} LIKE ${namePattern}`,
    steamId64Equals(players.steamId64, search.trim()),
    sql`${players.eosId} = ${search}`,
    nameHistoryMatch,
  );
  if (!filter) throw new Error('failed to build search filter');
  return filter;
}

const leaderboardsRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  fast.get(
    '/api/v1/leaderboards',
    {
      schema: {
        tags: ['leaderboards'],
        summary: 'Player leaderboards over materialised stat periods',
        querystring: leaderboardsQuery,
      },
      config: { permissions: ['player:view'], audit: false },
    },
    async (req, reply) => {
      const denied = panelGuard(req, reply);
      if (denied) return denied;

      const { metric, period, server_id, order, search } = req.query;
      let periodStart = resolvePeriodStart(period, req.query.period_start);
      let seasonMeta: SeasonMeta | null = null;

      if (period === 'season') {
        // Explicit period_start selects a specific (possibly closed) season —
        // that is how the UI browses the archive. Omitting it means "the season
        // running right now", which the `seasons_one_active` index guarantees is
        // at most one row.
        const [row] = periodStart
          ? await app.db
              .select()
              .from(seasons)
              .where(sql`(${seasons.startsAt} AT TIME ZONE 'UTC')::date = ${periodStart}::date`)
              .limit(1)
          : await app.db.select().from(seasons).where(eq(seasons.status, 'active')).limit(1);

        if (!periodStart) {
          if (!row) {
            reply.code(400);
            return {
              error: { code: 'no_active_season', message: 'Активный сезон не задан.' },
            };
          }
          periodStart = seasonPeriodStart(row);
        }
        seasonMeta = row ? serializeSeason(row) : null;
      }

      if (periodStart === null) {
        reply.code(400);
        return { error: { code: 'invalid_period', message: 'period_start is required' } };
      }

      const [economyRow] = await app.db
        .select({ enabled: economySettings.economyEnabled })
        .from(economySettings)
        .limit(1);
      const economyEnabled = economyRow?.enabled ?? false;

      if (ECONOMY_METRICS.has(metric) && !economyEnabled) {
        return reply.send({
          metric,
          period,
          period_start: periodStart,
          season: seasonMeta,
          server_id: server_id === 'all' ? null : server_id,
          available: false,
          combat_available: COMBAT_STATS_AVAILABLE,
          economy_enabled: false,
          total_rows: 0,
          total_pages: 1,
          rows: [],
        });
      }

      if (search) {
        const rateKey = `${SEARCH_RATE_LIMIT_PREFIX}${req.ip}:${req.user?.playerId ?? ''}`;
        // INCR and EXPIRE NX in one MULTI: the key can never be left without a
        // TTL (which would lock search for this caller forever), and NX keeps a
        // live window from being extended by every further search.
        const results = await app.redis
          .multi()
          .incr(rateKey)
          .expire(rateKey, SEARCH_RATE_LIMIT_WINDOW_SECONDS, 'NX')
          .exec()
          .catch(() => null);
        const hits = Number(results?.[0]?.[1] ?? 0);
        if (hits > SEARCH_RATE_LIMIT_PER_MINUTE) {
          reply.code(429);
          return {
            error: { code: 'rate_limited', message: 'Слишком много запросов поиска.' },
          };
        }
      }

      const perPage = req.query.per_page ?? req.query.limit;
      const limit = perPage;
      const offset =
        req.query.page !== undefined ? (req.query.page - 1) * perPage : req.query.offset;

      const serverFilter =
        server_id === 'all'
          ? isNull(playerStatPeriods.serverId)
          : eq(playerStatPeriods.serverId, server_id);
      const searchFilter = search ? buildSearchFilter(search) : undefined;
      const boardClause = and(
        eq(playerStatPeriods.periodType, period),
        eq(playerStatPeriods.periodStart, periodStart),
        serverFilter,
      );
      const whereClause = and(boardClause, searchFilter);

      const cacheKey = `${CACHE_PREFIX}${metric}:${period}:${periodStart}:${server_id}:${order}:${search ?? ''}:${limit}:${offset}:econ${economyEnabled ? 1 : 0}`;
      const cached = await app.redis.get(cacheKey).catch(() => null);
      if (cached) {
        reply.header('x-cache', 'hit');
        reply.type(JSON_CONTENT_TYPE);
        return reply.send(cached);
      }

      const metricColumn = playerStatPeriods[METRIC_FIELDS[metric]];
      // The board is walked in index order (`player_stat_periods_<metric>_idx`:
      // period_type, period_start, server_id, metric DESC, player_id), so the
      // page costs `offset + limit` index entries instead of a sort of the
      // whole board. `server_id` leads the ORDER BY because Postgres does not
      // treat `server_id IS NULL` as a constant for index ordering; for a
      // single server it is constant and for the rollup always NULL, so it
      // never changes the order. Ascending is the exact mirror of descending
      // (ties by player_id flip too), which is what lets one index serve both.
      // NULLS LAST / NULLS FIRST spell out the order the indexes were built in
      // (Drizzle's `.desc()` is DESC NULLS LAST) so Postgres can use them; the
      // metric columns are NOT NULL, so the spelling never changes a row's place.
      const boardOrder =
        order === 'asc'
          ? [
              desc(playerStatPeriods.serverId),
              sql`${metricColumn} ASC NULLS FIRST`,
              desc(playerStatPeriods.playerId),
            ]
          : [
              asc(playerStatPeriods.serverId),
              sql`${metricColumn} DESC NULLS LAST`,
              asc(playerStatPeriods.playerId),
            ];

      // The page is chosen from the stat rows alone (index-only: player_id plus
      // the ordering columns), and only the returned rows are read in full and
      // joined to players. A search needs players for its filter, so there the
      // page selection joins players as well.
      let pageSelection = app.db
        .select({ playerId: playerStatPeriods.playerId, metricValue: metricColumn })
        .from(playerStatPeriods)
        .$dynamic();
      let boardCount = app.db
        .select({ total: sql<number>`COUNT(*)::int` })
        .from(playerStatPeriods)
        .$dynamic();
      if (searchFilter) {
        pageSelection = pageSelection.innerJoin(
          players,
          eq(players.id, playerStatPeriods.playerId),
        );
        boardCount = boardCount.innerJoin(players, eq(players.id, playerStatPeriods.playerId));
      }
      const page = pageSelection
        .where(whereClause)
        .orderBy(...boardOrder)
        .limit(limit)
        .offset(offset)
        .as('page');
      const pageOrder =
        order === 'asc'
          ? [asc(metricColumn), desc(playerStatPeriods.playerId)]
          : [desc(metricColumn), asc(playerStatPeriods.playerId)];

      let rows: Array<{
        rank: number;
        playerId: string;
        currentName: string;
        steamId64: bigint | null;
        eosId: string | null;
        metricValue: number;
        onlineSeconds: number;
        seedingSeconds: number;
        kills: number;
        deaths: number;
        revives: number;
        teamkills: number;
        kdRatio: number;
        matchesPlayed: number;
        boostSeconds: number;
        bonusPoints: number;
      }>;
      let total: number;
      try {
        const [pageRows, [countRow]] = await Promise.all([
          app.db
            .select({
              playerId: playerStatPeriods.playerId,
              currentName: players.canonicalName,
              steamId64: players.steamId64,
              eosId: players.eosId,
              metricValue: metricColumn,
              onlineSeconds: playerStatPeriods.onlineSeconds,
              seedingSeconds: playerStatPeriods.seedingSeconds,
              kills: playerStatPeriods.kills,
              deaths: playerStatPeriods.deaths,
              revives: playerStatPeriods.revives,
              teamkills: playerStatPeriods.teamkills,
              kdRatio: playerStatPeriods.kdRatio,
              matchesPlayed: playerStatPeriods.matchesPlayed,
              boostSeconds: playerStatPeriods.boostSeconds,
              bonusPoints: playerStatPeriods.bonusPoints,
            })
            .from(page)
            .innerJoin(
              playerStatPeriods,
              and(eq(playerStatPeriods.playerId, page.playerId), boardClause),
            )
            .innerJoin(players, eq(players.id, playerStatPeriods.playerId))
            .orderBy(...pageOrder),
          boardCount.where(whereClause),
        ]);
        total = countRow?.total ?? 0;

        // Without a search the page is a slice of the board, so a row's rank is
        // its position. A searched row keeps its place on the whole board
        // (#176): numbered by one window over the stat rows alone, which walks
        // the same index and needs no sort.
        let ranks: Map<string, number> | null = null;
        if (searchFilter && pageRows.length > 0) {
          const ranked = app.db
            .select({
              playerId: playerStatPeriods.playerId,
              rank: sql<number>`row_number() OVER (ORDER BY ${sql.join(boardOrder, sql`, `)})`.as(
                'rank',
              ),
            })
            .from(playerStatPeriods)
            .where(boardClause)
            .as('ranked');
          const rankRows = await app.db
            .select({ playerId: ranked.playerId, rank: ranked.rank })
            .from(ranked)
            .where(
              inArray(
                ranked.playerId,
                pageRows.map((row) => row.playerId),
              ),
            );
          ranks = new Map(rankRows.map((row) => [row.playerId, Number(row.rank)]));
        }
        rows = pageRows.map((row, index) => ({
          ...row,
          rank: ranks ? (ranks.get(row.playerId) ?? 0) : offset + index + 1,
        }));
      } catch (err) {
        req.log.error({ err, metric, period, periodStart }, 'leaderboard query failed');
        reply.code(500);
        return {
          error: { code: 'internal_error', message: 'Не удалось загрузить таблицу лидеров.' },
        };
      }

      const payload = {
        metric,
        period,
        period_start: periodStart,
        season: seasonMeta,
        server_id: server_id === 'all' ? null : server_id,
        available: true,
        combat_available: COMBAT_STATS_AVAILABLE,
        economy_enabled: economyEnabled,
        total_rows: total,
        total_pages: Math.max(1, Math.ceil(total / limit)),
        rows: rows.map((row) => ({
          rank: Number(row.rank),
          player_id: row.playerId,
          current_name: row.currentName,
          steam_id64: row.steamId64 === null ? null : row.steamId64.toString(),
          eos_id: row.eosId,
          metric_value: Number(row.metricValue),
          secondary: {
            online_seconds: row.onlineSeconds,
            seeding_seconds: row.seedingSeconds,
            kills: row.kills,
            deaths: row.deaths,
            revives: row.revives,
            teamkills: row.teamkills,
            kd: Number(row.kdRatio),
            matches_played: row.matchesPlayed,
            ...(economyEnabled
              ? {
                  boost_seconds: row.boostSeconds,
                  bonus_points: Number(row.bonusPoints),
                }
              : {}),
          },
        })),
      };

      const body = JSON.stringify(payload);
      await app.redis.set(cacheKey, body, 'EX', CACHE_TTL_SECONDS).catch(() => {});
      reply.header('x-cache', 'miss');
      reply.type(JSON_CONTENT_TYPE);
      return reply.send(body);
    },
  );
};

export default leaderboardsRoutes;
