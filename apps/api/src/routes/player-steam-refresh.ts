import { players } from '@squad/db/schema';
import { fetchSteamBans, fetchSteamOwnedGames, fetchSteamProfile } from '@squad/steam-api';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requestUser } from '../lib/request-user.js';

const playerIdParams = z.object({ playerId: z.guid() });

/**
 * Refreshes one user may trigger per minute. Each uncached player costs up to
 * three Steam Web API calls against the operator's shared daily key quota, so
 * the global 1200/min limit alone would let any `player:view` holder drain it
 * by walking player ids.
 */
export const STEAM_REFRESH_RATE_LIMIT_PER_MINUTE = 20;

/**
 * INT-1 (#76): on-demand Steam Web API enrichment for a single player.
 *
 * Gated by the catalog permission `player:view` — whoever may open the player
 * card may also refresh it, because the call changes no game state, only the
 * panel's copy of public Steam data.
 *
 * The three Steam reads go through the `@squad/steam-api` Redis caches shared
 * with the background refresh worker: profile 1 h, bans 6 h, owned games 24 h.
 * Repeated clicks persist the cached profile and owned games instead of burning
 * the operator's daily Steam quota, but the ban lookup bypasses its cache: a
 * refresh exists to pick up a new VAC or game ban, which the 6 h cache would
 * hide (the per-user rate limit below bounds the extra `GetPlayerBans` calls,
 * and the fresh answer is written back for everyone else). The write is all-or-nothing — if
 * any of the three reads fails, or `GetPlayerBans` omits the player, the route
 * answers 502 and leaves the stored snapshot untouched, so a partial outage
 * never produces a half-updated row or erases a recorded VAC status.
 *
 * Rate-limited per user ({@link STEAM_REFRESH_RATE_LIMIT_PER_MINUTE}): the
 * limit runs as a `preHandler`, after authentication, so it is keyed on the
 * caller's player id rather than a shared IP.
 */
const playerSteamRefreshRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  fast.post(
    '/api/v1/players/:playerId/steam-refresh',
    {
      schema: { params: playerIdParams },
      config: {
        permissions: ['player:view'],
        audit: { action: 'player.steam_refresh', resource: 'player' },
        rateLimit: {
          max: STEAM_REFRESH_RATE_LIMIT_PER_MINUTE,
          timeWindow: '1 minute',
          hook: 'preHandler',
          keyGenerator: (req) => `steam-refresh:${requestUser(req).playerId ?? req.ip}`,
        },
      },
    },
    async (req, reply) => {
      const playerId = req.params.playerId;
      const [player] = await app.db
        .select({ id: players.id, steamId64: players.steamId64 })
        .from(players)
        .where(eq(players.id, playerId))
        .limit(1);
      if (!player) {
        reply.code(404);
        return { error: 'player_not_found' };
      }
      if (player.steamId64 == null) {
        reply.code(409);
        return { error: 'no_steam_id' };
      }
      const apiKey = app.config.STEAM_API_KEY ?? '';
      if (!apiKey) {
        reply.code(503);
        return { error: 'steam_api_key_missing' };
      }

      const steamId64 = player.steamId64;
      const deps = { apiKey, redis: app.redis };
      const [profile, bans, ownedGames] = await Promise.all([
        fetchSteamProfile(steamId64, deps),
        fetchSteamBans([steamId64], { ...deps, bypassCache: true }),
        fetchSteamOwnedGames(steamId64, deps),
      ]);
      // A bans answer that omits this player is a failed read, not a clean
      // record: persisting it would overwrite a real VAC status with "clean"
      // (the steam-refresh worker treats the same gap as a failure).
      const ban = bans?.get(String(steamId64));
      if (!profile || !ban || !ownedGames) {
        req.log.warn(
          {
            steamId64: String(steamId64),
            profile: profile !== null,
            bans: ban !== undefined,
            ownedGames: ownedGames !== null,
          },
          'steam refresh aborted: Steam Web API did not answer',
        );
        reply.code(502);
        return { error: 'steam_api_error' };
      }

      const vacBanCount = ban.vacBanCount;
      const gameBanCount = ban.gameBanCount;
      // Steam reports DaysSinceLastBan = 0 for a spotless account, which is
      // indistinguishable from "banned today"; only keep it when a ban exists.
      const daysSinceLastBan = vacBanCount > 0 || gameBanCount > 0 ? ban.daysSinceLastBan : null;
      const snapshot = {
        avatarUrl: profile.avatarUrl || null,
        personaName: profile.persona || null,
        profileVisibility: profile.visibility,
        steamAccountCreatedAt:
          profile.createdAt === null ? null : new Date(profile.createdAt * 1000),
        vacBanned: ban.vacBanned,
        vacBanCount,
        gameBanCount,
        daysSinceLastBan,
        ownsSquad: ownedGames.ownsSquad,
        steamPlaytimeMinutes: ownedGames.playtimeMinutes,
        steamCheckedAt: new Date(),
      };

      await app.db.update(players).set(snapshot).where(eq(players.id, playerId));

      return {
        avatar_url: snapshot.avatarUrl,
        persona_name: snapshot.personaName,
        profile_visibility: snapshot.profileVisibility,
        steam_account_created_at: snapshot.steamAccountCreatedAt?.toISOString() ?? null,
        vac_banned: snapshot.vacBanned,
        vac_ban_count: snapshot.vacBanCount,
        game_ban_count: snapshot.gameBanCount,
        days_since_last_ban: snapshot.daysSinceLastBan,
        owns_squad: snapshot.ownsSquad,
        steam_playtime_minutes: snapshot.steamPlaytimeMinutes,
        steam_checked_at: snapshot.steamCheckedAt.toISOString(),
      };
    },
  );
};

export default playerSteamRefreshRoutes;
