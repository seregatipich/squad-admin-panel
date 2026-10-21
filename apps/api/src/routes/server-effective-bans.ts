import { servers } from '@squad/db/schema';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { EFFECTIVE_BANS_OBSERVATION_DAYS, loadEffectiveBans } from '../lib/effective-bans.js';

const serverParams = z.object({ id: z.uuid() });

/**
 * Read-only view of the bans one server enforces, for issue #196 phase 3: the panel's own ledger
 * bans plus the bans the game's log shows that the panel did not write. See `loadEffectiveBans`
 * for the sources and what the view cannot know.
 */
const serverEffectiveBansRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  fast.get(
    '/api/v1/servers/:id/bans/effective',
    {
      schema: { params: serverParams },
      config: { permissions: ['player:view'], audit: false },
    },
    async (req, reply) => {
      const [server] = await app.db
        .select({ id: servers.id })
        .from(servers)
        .where(and(eq(servers.id, req.params.id), isNull(servers.deletedAt)))
        .limit(1);
      if (!server) return reply.code(404).send({ error: 'server_not_found' });

      const now = new Date();
      const { entries, logObservation } = await loadEffectiveBans(app.db, server.id, now);
      return {
        server_id: server.id,
        generated_at: now.toISOString(),
        observation_days: EFFECTIVE_BANS_OBSERVATION_DAYS,
        log_observation: logObservation,
        bans: entries.map((entry) => ({
          state: entry.state,
          provenance: entry.provenance,
          enforced_via: entry.enforcedVia,
          moderation_action_id: entry.moderationActionId,
          player_id: entry.playerId,
          name: entry.name,
          steam_id64: entry.steamId64,
          eos_id: entry.eosId,
          reason: entry.reason,
          issued_at: entry.issuedAt.toISOString(),
          expires_at: entry.expiresAt?.toISOString() ?? null,
          observed_at: entry.observedAt?.toISOString() ?? null,
          last_join_refused_at: entry.lastJoinRefusedAt?.toISOString() ?? null,
        })),
      };
    },
  );
};

export default serverEffectiveBansRoutes;
