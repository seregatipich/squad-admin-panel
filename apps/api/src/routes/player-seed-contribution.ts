import { playerDailyPresence, servers } from '@squad/db/schema';
import { and, asc, eq, gte, lte, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';

const DAY_MS = 86_400_000;
const DEFAULT_WINDOW_DAYS = 30;
const MIN_WINDOW_DAYS = 1;
const MAX_WINDOW_DAYS = 90;

const playerIdParams = z.object({ playerId: z.guid() });
const seedContributionQuery = z.object({
  days: z.coerce
    .number()
    .int()
    .min(MIN_WINDOW_DAYS)
    .max(MAX_WINDOW_DAYS)
    .default(DEFAULT_WINDOW_DAYS),
});

function resolveWindow(days: number): { fromDay: string; toDay: string } {
  const toDay = new Date().toISOString().slice(0, 10);
  const toMidnight = Date.parse(`${toDay}T00:00:00.000Z`);
  const fromDay = new Date(toMidnight - (days - 1) * DAY_MS).toISOString().slice(0, 10);
  return { fromDay, toDay };
}

/**
 * Read surface for a player's seed-time counter: aggregates
 * `player_daily_presence.seed_seconds` over a rolling window, per server and
 * per day. worker-presence-daily (`recomputeDailyPresence`) fills the column
 * from the player's sessions in `seed` mode, which worker-rcon opens while the
 * server's seeding state machine (`apps/workers/src/rcon/seeding.ts`) reports
 * `seeding`. Seeding earns no bonus (#206), so the response carries time only.
 */
const playerSeedContributionRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  fast.get(
    '/api/v1/players/:playerId/seed-contribution',
    {
      schema: { params: playerIdParams, querystring: seedContributionQuery },
      config: { permissions: ['player:view'], audit: false },
    },
    async (req) => {
      const { playerId } = req.params;
      const { days } = req.query;
      const { fromDay, toDay } = resolveWindow(days);

      const byServerRows = await app.db
        .select({
          serverId: playerDailyPresence.serverId,
          serverName: servers.displayName,
          serverSlug: servers.slug,
          seedSeconds: sql<number>`COALESCE(SUM(${playerDailyPresence.seedSeconds}), 0)::int`,
        })
        .from(playerDailyPresence)
        .leftJoin(servers, eq(servers.id, playerDailyPresence.serverId))
        .where(
          and(
            eq(playerDailyPresence.playerId, playerId),
            gte(playerDailyPresence.day, fromDay),
            lte(playerDailyPresence.day, toDay),
          ),
        )
        .groupBy(playerDailyPresence.serverId, servers.displayName, servers.slug);

      const byServer = byServerRows
        .map((row) => ({
          server_id: row.serverId,
          server_name: row.serverName,
          server_slug: row.serverSlug,
          seed_seconds: row.seedSeconds,
        }))
        .sort((a, b) => b.seed_seconds - a.seed_seconds);

      const totalSeedSeconds = byServer.reduce((acc, row) => acc + row.seed_seconds, 0);

      const seriesRows = await app.db
        .select({
          day: playerDailyPresence.day,
          seedSeconds: sql<number>`COALESCE(SUM(${playerDailyPresence.seedSeconds}), 0)::int`,
        })
        .from(playerDailyPresence)
        .where(
          and(
            eq(playerDailyPresence.playerId, playerId),
            gte(playerDailyPresence.day, fromDay),
            lte(playerDailyPresence.day, toDay),
          ),
        )
        .groupBy(playerDailyPresence.day)
        .orderBy(asc(playerDailyPresence.day));

      const series = seriesRows.map((row) => ({ day: row.day, seed_seconds: row.seedSeconds }));

      return {
        window: { from: fromDay, to: toDay, days },
        total_seed_seconds: totalSeedSeconds,
        by_server: byServer,
        series,
      };
    },
  );
};

export default playerSeedContributionRoutes;
