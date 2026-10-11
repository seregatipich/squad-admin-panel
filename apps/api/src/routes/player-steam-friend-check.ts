import { players } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { panelGuard } from '../lib/panel-guard.js';
import { fetchSteamFriendCheck } from '../lib/steam-friends.js';

const playerIdParams = z.object({ playerId: z.guid() });
const query = z.object({
  other: z.guid(),
  /** `true` skips the 24-hour cache (the «Перепроверить» button). */
  fresh: z.enum(['true', 'false']).optional(),
});

/**
 * Checks one user may run per minute. An uncached check costs up to two Steam
 * Web API calls against the operator's shared daily key quota (see
 * `STEAM_REFRESH_RATE_LIMIT_PER_MINUTE` in `player-steam-refresh.ts`), and
 * `fresh=true` makes every check uncached, so the global 1200/min limit alone
 * would let any `player:view` holder drain the key.
 */
export const STEAM_FRIEND_CHECK_RATE_LIMIT_PER_MINUTE = 20;

/**
 * ALT-5 Steam-friend edge check, gated by panel_access and rate-limited per
 * user ({@link STEAM_FRIEND_CHECK_RATE_LIMIT_PER_MINUTE}); the limit runs as a
 * `preHandler`, after authentication, so it is keyed on the caller's player id.
 */
const playerSteamFriendCheckRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  fast.get(
    '/api/v1/players/:playerId/steam-friend-check',
    {
      schema: { params: playerIdParams, querystring: query },
      config: {
        permissions: ['player:view'],
        audit: false,
        rateLimit: {
          max: STEAM_FRIEND_CHECK_RATE_LIMIT_PER_MINUTE,
          timeWindow: '1 minute',
          hook: 'preHandler',
          keyGenerator: (req) => `steam-friend-check:${req.user?.playerId ?? req.ip}`,
        },
      },
    },
    async (req, reply) => {
      const denied = panelGuard(req, reply);
      if (denied) return denied;
      if (req.params.playerId === req.query.other) {
        reply.code(422);
        return { error: 'same_player' };
      }

      const rows = await app.db
        .select({ id: players.id, steamId64: players.steamId64 })
        .from(players)
        .where(eq(players.id, req.params.playerId));
      const otherRows = await app.db
        .select({ id: players.id, steamId64: players.steamId64 })
        .from(players)
        .where(eq(players.id, req.query.other));
      const player = rows[0];
      const other = otherRows[0];
      if (!player || !other) {
        reply.code(404);
        return { error: 'player_not_found' };
      }
      if (player.steamId64 == null || other.steamId64 == null) {
        return { in_friend: null, reason: 'no_steam_id', cached: false };
      }
      const result = await fetchSteamFriendCheck(player.steamId64, other.steamId64, {
        apiKey: app.config.STEAM_API_KEY ?? '',
        redis: app.redis,
        bypassCache: req.query.fresh === 'true',
      });
      return {
        in_friend: result.inFriend,
        reason: result.reason,
        cached: result.cached,
      };
    },
  );
};

export default playerSteamFriendCheckRoutes;
