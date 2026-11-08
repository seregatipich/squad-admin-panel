import { computeKdRatio } from '@squad/db';
import {
  matches,
  matchPlayers,
  playerKitTime,
  playerStatPeriods,
  players,
  playerVehicleKills,
  playerVehicleStats,
  playerWeaponStats,
  vehicleCatalog,
} from '@squad/db/schema';
import { resolveCatalogAssetId } from '@squad/shared-config/vehicle-catalog';
import { and, asc, desc, eq, isNull, type SQL, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { combatGuard } from '../lib/combat-guard.js';
import { toIso } from '../lib/iso-date.js';

const CACHE_PREFIX = 'dossier:';
const CACHE_TTL_SECONDS = 60;
/**
 * Most rows returned for each of `vehicles` and `vehicle_kills` (top by kills
 * / destroyed count); bounds the response and its cached copy in Redis.
 */
export const DOSSIER_VEHICLE_ROWS_LIMIT = 100;

const playerIdParams = z.object({ playerId: z.guid() });

const dossierQuery = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  serverId: z.union([z.literal('all'), z.guid()]).default('all'),
  weaponsLimit: z.coerce.number().int().min(1).max(100).default(20),
});

/** numeric columns come back as strings from postgres; expose null (UI renders "—") or a number. */
function toNumber(value: string | null): number | null {
  return value === null ? null : Number(value);
}

/** A `vehicles` row of the dossier: the aggregate rows of one vehicle, merged. */
interface DossierVehicleRow {
  vehicle_asset_id: string;
  catalog_asset_id: string | null;
  name_en: string | null;
  name_ru: string | null;
  vehicle_class: string | null;
  unlocalized: boolean;
  kills: number;
  damage: number | null;
}

/** A `vehicle_kills` row of the dossier: one vehicle destroyed with one weapon, merged. */
interface DossierVehicleKillRow {
  victim_vehicle_asset_id: string;
  catalog_asset_id: string | null;
  name_en: string | null;
  name_ru: string | null;
  vehicle_class: string | null;
  unlocalized: boolean;
  weapon: string;
  destroyed_count: number;
}

/** Raw SQL aggregates bypass drizzle's column mapping: normalise Date-or-text timestamps. */
/**
 * One consolidated read-only dossier payload per player.
 *
 * Assembles every dossier section in a single response:
 * - `skill` aggregates live over `match_players ⋈ matches`, **excluding seed
 *   matches** (`matches.is_seed`) — a warm-up round on an empty server is not
 *   game statistics (outcome rule and `winrate = wins/(wins+losses)` → `null`
 *   as in the player-matches route; `damage_dealt` is a
 *   permanent `null`).
 * - `kd_trend` groups the very same matches by month, so the chart can never
 *   disagree with the summary above it.
 * - `skill.online_seconds` is the one figure still read from the materialised
 *   `player_stat_periods` month rows (`serverId=all` → the `server_id IS NULL`
 *   rollup): it is time on the servers, not a combat aggregate, so a month
 *   spent seeding counts in full.
 * - `weapons` (top `weaponsLimit` by kills) + `weapons_total` (full distinct
 *   weapon count) from `player_weapon_stats`.
 * - `vehicles` / `vehicle_kills` from `player_vehicle_stats` /
 *   `player_vehicle_kills`, enriched from `vehicle_catalog` through
 *   `resolveCatalogAssetId` (a stored engine class name such as `BP_BMP1_INS`
 *   finds its catalog row `BMP1` through the blueprint table). The rows that
 *   resolve to one catalog vehicle are summed into one row whose
 *   `vehicle_asset_id` / `victim_vehicle_asset_id` is that catalog id (rows
 *   stored before the blueprint table was applied are one per class name);
 *   `catalog_asset_id` repeats it. A stored id with no catalog row keeps its
 *   own id, `catalog_asset_id: null`, `unlocalized: true` and null names. Each
 *   is capped at {@link DOSSIER_VEHICLE_ROWS_LIMIT} stored rows, before merging.
 *
 * The section queries are independent and run concurrently.
 * - `kits` from `player_kit_time`, summed across servers for `serverId=all`.
 *
 * `serverId=<uuid>` filters only `kits` and `skill`/`kd_trend` — the
 * weapon/vehicle aggregate tables carry no server dimension and stay
 * lifetime, reported as `period: "all"`. Requires the `combat:view` role flag
 * for every player except the caller's own; responses cache in Redis for 60 s
 * (`x-cache: hit|miss`).
 */
const playerDossierRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  fast.get(
    '/api/v1/players/:playerId/dossier',
    {
      schema: { params: playerIdParams, querystring: dossierQuery },
      config: { permissions: ['player:view'], audit: false },
    },
    async (req, reply) => {
      const { playerId } = req.params;
      const denied = combatGuard(req, reply, playerId);
      if (denied) return denied;

      const { from, to, serverId, weaponsLimit } = req.query;

      const known = await app.db
        .select({ id: players.id })
        .from(players)
        .where(eq(players.id, playerId))
        .limit(1);
      if (known.length === 0) return reply.code(404).send({ error: 'player_not_found' });

      const cacheKey = `${CACHE_PREFIX}${playerId}:${from?.toISOString() ?? ''}:${
        to?.toISOString() ?? ''
      }:${serverId}:${weaponsLimit}`;
      const cached = await app.redis.get(cacheKey).catch(() => null);
      if (cached) {
        reply.header('x-cache', 'hit');
        return reply.send(JSON.parse(cached));
      }

      // Seed matches do not count as gameplay statistics: they are a warm-up on an empty server,
      // where K/D and win rate do not mean the same as in a real fight.
      const skillConditions: (SQL | undefined)[] = [
        eq(matchPlayers.playerId, playerId),
        eq(matches.isSeed, false),
      ];
      if (serverId !== 'all') skillConditions.push(eq(matches.serverId, serverId));
      // The window bounds go into the query as strings, not Date objects: postgres.js refuses to
      // serialize a Date that arrives through an `sql` template, and the whole route used to fail
      // with 500 on any `?from=`/`?to=`, that is on every period choice except "All time".
      if (from)
        skillConditions.push(sql`${matches.startedAt} >= ${from.toISOString()}::timestamptz`);
      if (to) {
        skillConditions.push(
          sql`${matches.startedAt} < ${to.toISOString()}::timestamptz + INTERVAL '1 day'`,
        );
      }

      const winExpr = sql`${matches.winner} = 'team' || ${matchPlayers.team}`;
      const skillQuery = app.db
        .select({
          kills: sql<number>`COALESCE(SUM(${matchPlayers.kills}), 0)::int`,
          deaths: sql<number>`COALESCE(SUM(${matchPlayers.deaths}), 0)::int`,
          teamkills: sql<number>`COALESCE(SUM(${matchPlayers.teamkills}), 0)::int`,
          revives: sql<number>`COALESCE(SUM(${matchPlayers.revives}), 0)::int`,
          matches: sql<number>`COUNT(DISTINCT ${matches.id})::int`,
          wins: sql<number>`COUNT(*) FILTER (WHERE ${winExpr})::int`,
          losses: sql<number>`COUNT(*) FILTER (WHERE ${matches.winner} IN ('team1', 'team2')
            AND ${matchPlayers.team} IS NOT NULL AND NOT (${winExpr}))::int`,
          draws: sql<number>`COUNT(*) FILTER (WHERE ${matches.winner} = 'draw')::int`,
        })
        .from(matchPlayers)
        .innerJoin(matches, eq(matches.id, matchPlayers.matchId))
        .where(and(...skillConditions));

      const monthConditions: (SQL | undefined)[] = [
        eq(playerStatPeriods.playerId, playerId),
        eq(playerStatPeriods.periodType, 'month'),
        serverId === 'all'
          ? isNull(playerStatPeriods.serverId)
          : eq(playerStatPeriods.serverId, serverId),
      ];
      // `period_start` is a date and has to be compared with a date, not with a point in time:
      // casting to timestamptz would move a midnight `from` into the previous month on any
      // negative server offset.
      if (from) {
        monthConditions.push(
          sql`${playerStatPeriods.periodStart} >= date_trunc('month', ${from.toISOString()}::date)::date`,
        );
      }
      if (to)
        monthConditions.push(sql`${playerStatPeriods.periodStart} <= ${to.toISOString()}::date`);

      // The trend is computed from the same matches as the summary, not from the materialized
      // `player_stat_periods` rows: those do not separate seed matches, so the chart would disagree
      // with the figures above it. Months without matches do not appear on their own, since the
      // grouping does not create them.
      const trendMonth = sql`to_char(date_trunc('month', ${matches.startedAt}), 'YYYY-MM-DD')`;
      const trendQuery = app.db
        .select({
          month: sql<string>`${trendMonth}`,
          kills: sql<number>`COALESCE(SUM(${matchPlayers.kills}), 0)::int`,
          deaths: sql<number>`COALESCE(SUM(${matchPlayers.deaths}), 0)::int`,
        })
        .from(matchPlayers)
        .innerJoin(matches, eq(matches.id, matchPlayers.matchId))
        .where(and(...skillConditions))
        .groupBy(trendMonth)
        .orderBy(asc(trendMonth));

      const onlineQuery = app.db
        .select({ seconds: sql<string>`COALESCE(SUM(${playerStatPeriods.onlineSeconds}), 0)` })
        .from(playerStatPeriods)
        .where(and(...monthConditions));

      const weaponFilter = eq(playerWeaponStats.playerId, playerId);
      const weaponQuery = app.db
        .select({
          weapon: playerWeaponStats.weapon,
          kills: playerWeaponStats.kills,
          teamkills: playerWeaponStats.teamkills,
          damage: playerWeaponStats.damage,
          shotsEvents: playerWeaponStats.shotsEvents,
          lastUsedAt: playerWeaponStats.lastUsedAt,
        })
        .from(playerWeaponStats)
        .where(weaponFilter)
        .orderBy(desc(playerWeaponStats.kills), desc(playerWeaponStats.shotsEvents))
        .limit(weaponsLimit);

      const weaponCountQuery = app.db
        .select({ total: sql<number>`COUNT(*)::int` })
        .from(playerWeaponStats)
        .where(weaponFilter);

      const vehicleQuery = app.db
        .select({
          vehicleAssetId: playerVehicleStats.vehicleAssetId,
          kills: playerVehicleStats.kills,
          damage: playerVehicleStats.damage,
        })
        .from(playerVehicleStats)
        .where(eq(playerVehicleStats.playerId, playerId))
        .orderBy(desc(playerVehicleStats.kills))
        .limit(DOSSIER_VEHICLE_ROWS_LIMIT);

      const vehicleKillQuery = app.db
        .select({
          victimVehicleAssetId: playerVehicleKills.victimVehicleAssetId,
          weapon: playerVehicleKills.weapon,
          destroyedCount: playerVehicleKills.destroyedCount,
        })
        .from(playerVehicleKills)
        .where(eq(playerVehicleKills.playerId, playerId))
        .orderBy(desc(playerVehicleKills.destroyedCount))
        .limit(DOSSIER_VEHICLE_ROWS_LIMIT);

      const catalogQuery = app.db
        .select({
          assetId: vehicleCatalog.assetId,
          nameEn: vehicleCatalog.nameEn,
          nameRu: vehicleCatalog.nameRu,
          vehicleClass: vehicleCatalog.vehicleClass,
        })
        .from(vehicleCatalog);

      const kitConditions: (SQL | undefined)[] = [eq(playerKitTime.playerId, playerId)];
      if (serverId !== 'all') kitConditions.push(eq(playerKitTime.serverId, serverId));
      const kitSeconds = sql`SUM(${playerKitTime.seconds})`;
      const kitQuery = app.db
        .select({
          kit: playerKitTime.kit,
          seconds: sql<string>`${kitSeconds}`,
          lastPlayedAt: sql<Date | string | null>`MAX(${playerKitTime.lastPlayedAt})`,
        })
        .from(playerKitTime)
        .where(and(...kitConditions))
        .groupBy(playerKitTime.kit)
        .orderBy(desc(kitSeconds));

      const [
        [skillRow],
        trendRows,
        [onlineRow],
        weaponRows,
        [weaponCount],
        vehicleRows,
        vehicleKillRows,
        catalogRows,
        kitRows,
      ] = await Promise.all([
        skillQuery,
        trendQuery,
        onlineQuery,
        weaponQuery,
        weaponCountQuery,
        vehicleQuery,
        vehicleKillQuery,
        catalogQuery,
        kitQuery,
      ]);
      const catalog = new Map(catalogRows.map((row) => [row.assetId, row]));
      const catalogIds = [...catalog.keys()];
      const catalogEntryFor = (storedId: string) => {
        const catalogAssetId = resolveCatalogAssetId(storedId, catalogIds);
        const entry = catalogAssetId === null ? undefined : catalog.get(catalogAssetId);
        return { catalogAssetId, entry };
      };

      // Rows stored before the blueprint table (one per class name) and rows stored under the
      // catalog id are one vehicle: merge them by the resolved catalog id, then order again.
      const vehicleTotals = new Map<string, DossierVehicleRow>();
      for (const row of vehicleRows) {
        const { catalogAssetId, entry } = catalogEntryFor(row.vehicleAssetId);
        const vehicleAssetId = catalogAssetId ?? row.vehicleAssetId;
        const damage = toNumber(row.damage);
        const total = vehicleTotals.get(vehicleAssetId);
        if (total) {
          total.kills += row.kills;
          total.damage = damage === null ? total.damage : (total.damage ?? 0) + damage;
          continue;
        }
        vehicleTotals.set(vehicleAssetId, {
          vehicle_asset_id: vehicleAssetId,
          catalog_asset_id: catalogAssetId,
          name_en: entry?.nameEn ?? null,
          name_ru: entry?.nameRu ?? null,
          vehicle_class: entry?.vehicleClass ?? null,
          unlocalized: entry === undefined,
          kills: row.kills,
          damage,
        });
      }
      const vehicles = [...vehicleTotals.values()].sort((a, b) => b.kills - a.kills);

      const vehicleKillTotals = new Map<string, DossierVehicleKillRow>();
      for (const row of vehicleKillRows) {
        const { catalogAssetId, entry } = catalogEntryFor(row.victimVehicleAssetId);
        const victimVehicleAssetId = catalogAssetId ?? row.victimVehicleAssetId;
        const key = `${victimVehicleAssetId}\u0000${row.weapon}`;
        const total = vehicleKillTotals.get(key);
        if (total) {
          total.destroyed_count += row.destroyedCount;
          continue;
        }
        vehicleKillTotals.set(key, {
          victim_vehicle_asset_id: victimVehicleAssetId,
          catalog_asset_id: catalogAssetId,
          name_en: entry?.nameEn ?? null,
          name_ru: entry?.nameRu ?? null,
          vehicle_class: entry?.vehicleClass ?? null,
          unlocalized: entry === undefined,
          weapon: row.weapon,
          destroyed_count: row.destroyedCount,
        });
      }
      const vehicleKills = [...vehicleKillTotals.values()].sort(
        (a, b) => b.destroyed_count - a.destroyed_count,
      );

      // A grand-total aggregate always yields one row; the fallback only
      // satisfies the type system.
      const { kills, deaths, teamkills, revives, wins, losses, draws } = skillRow ?? {
        kills: 0,
        deaths: 0,
        teamkills: 0,
        revives: 0,
        wins: 0,
        losses: 0,
        draws: 0,
      };
      const decided = wins + losses;
      const payload = {
        skill: {
          kills,
          deaths,
          kd: computeKdRatio(kills, deaths),
          teamkills,
          revives,
          damage_dealt: null,
          online_seconds: Number(onlineRow?.seconds ?? 0),
          matches: skillRow?.matches ?? 0,
          wins,
          losses,
          draws,
          winrate: decided === 0 ? null : wins / decided,
        },
        kd_trend: trendRows.map((row) => ({
          month: row.month,
          kills: row.kills,
          deaths: row.deaths,
        })),
        weapons: weaponRows.map((row) => ({
          weapon: row.weapon,
          kills: row.kills,
          teamkills: row.teamkills,
          damage: toNumber(row.damage),
          shots_events: row.shotsEvents,
          last_used_at: row.lastUsedAt?.toISOString() ?? null,
        })),
        weapons_total: weaponCount?.total ?? 0,
        vehicles,
        vehicle_kills: vehicleKills,
        kits: kitRows.map((row) => ({
          kit: row.kit,
          seconds: Number(row.seconds),
          last_played_at: toIso(row.lastPlayedAt),
        })),
        period: 'all',
        server_id: serverId === 'all' ? null : serverId,
      };

      await app.redis
        .set(cacheKey, JSON.stringify(payload), 'EX', CACHE_TTL_SECONDS)
        .catch(() => {});
      reply.header('x-cache', 'miss');
      return reply.send(payload);
    },
  );
};

export default playerDossierRoutes;
