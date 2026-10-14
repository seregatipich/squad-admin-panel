import { players } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { computeAltCandidates } from '../lib/alt-candidates.js';

const LIMIT_DEFAULT = 50;
const LIMIT_MAX = 100;

const playerIdParams = z.object({ playerId: z.guid() });
const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(LIMIT_MAX).default(LIMIT_DEFAULT),
  offset: z.coerce.number().int().min(0).default(0),
});

/**
 * Candidate engine for "possible alt accounts": everyone who has ever logged in from an IP the
 * target also used, scored by tunable heuristics on top of the raw shared-IP signal (shared
 * historical nicknames, a "young" account created after the target's last ban, SteamID64 proximity
 * suggesting batch registration), minus the co-play anti-signal: a pair whose rolling
 * `player_coplay.overlap_seconds` (see `@squad/db` `COPLAY_WINDOW_DAYS`) meets the configured
 * threshold looks more like friends than an alt pair, so `weight_coplay_overlap` is subtracted from
 * the score. Gated on the fine `player:view_ips` permission; without it the endpoint returns 403
 * and leaks no IPs or candidates.
 *
 * Ban convention: `has_active_ban` is true when the candidate has an active moderation ban (see
 * `loadModerationBanStates`: an unreverted, unexpired `action_type = 'ban'` row) or an
 * `external_bans` row that is neither revoked nor expired; `has_permanent_ban` narrows that to bans
 * with no expiry. The young-account signal dates from the target's latest unreverted `ban` row,
 * never an `unban` or a kick.
 *
 * Scale: at most {@link CANDIDATE_CAP} candidates are scored per request and their ids travel as
 * one array parameter, so a CGNAT-sized match set neither overflows Postgres' bind-parameter limit
 * nor scores unboundedly. `total` counts the scored candidates.
 *
 * Each candidate also carries `link`, the durable admin verdict for that pair from `player_links`
 * (`{id, link_type, status, note, decided_by_name, decided_at}` or `null` if undecided). Rejected
 * pairs are deliberately not filtered out here, so a caller can tell "no candidate" apart from
 * "considered and rejected"; hiding them is the web layer's job.
 */
const playerAltCandidatesRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  fast.get(
    '/api/v1/players/:playerId/alt-candidates',
    {
      schema: { params: playerIdParams, querystring: listQuery },
      config: { permissions: ['player:view_ips'], audit: false },
    },
    async (req, reply) => {
      const { playerId } = req.params;
      const { limit, offset } = req.query;

      const [target] = await app.db
        .select({
          id: players.id,
          steamId64: players.steamId64,
        })
        .from(players)
        .where(eq(players.id, playerId))
        .limit(1);
      if (!target) return reply.code(404).send({ error: 'player_not_found' });

      const candidates = await computeAltCandidates(app.db, target);

      return {
        candidates: candidates.slice(offset, offset + limit),
        total: candidates.length,
        limit,
        offset,
      };
    },
  );
};

export default playerAltCandidatesRoutes;
