import { servers } from '@squad/db/schema';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { loadEffectiveAdmins } from '../lib/effective-admins.js';

const serverParams = z.object({ id: z.uuid() });

/**
 * Read-only view of the admins one server is meant to enforce, for issue #196 phase 4: the
 * panel's roles, admins and clan-priority members as config-sync writes them and the remote list
 * serves them, with how they reach this server and when the server last pulled the list. See
 * `loadEffectiveAdmins` for the sources and what the view cannot know.
 */
const serverEffectiveAdminsRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  fast.get(
    '/api/v1/servers/:id/admins/effective',
    {
      schema: { params: serverParams },
      config: { permissions: ['admin_group:view'], audit: false },
    },
    async (req, reply) => {
      const [server] = await app.db
        .select({ id: servers.id })
        .from(servers)
        .where(and(eq(servers.id, req.params.id), isNull(servers.deletedAt)))
        .limit(1);
      if (!server) return reply.code(404).send({ error: 'server_not_found' });

      const now = new Date();
      const view = await loadEffectiveAdmins(app.db, server.id, now);
      return {
        server_id: server.id,
        generated_at: now.toISOString(),
        runtime: view.runtime,
        delivery: view.delivery,
        admins_via_remote_list: view.adminsViaRemoteList,
        pull: {
          token_count: view.pull.tokenCount,
          last_fetched_at: view.pull.lastFetchedAt?.toISOString() ?? null,
          pulling: view.pull.pulling,
        },
        groups_count: view.groupsCount,
        admins_count: view.adminsCount,
        groups: view.groups.map((group) => ({
          name: group.name,
          permissions: group.permissions,
          in_list: group.inList,
          skip_reason: group.skipReason,
        })),
        admins: view.admins.map((admin) => ({
          eos_id: admin.eosId,
          steam_id64: admin.steamId64,
          player_id: admin.playerId,
          name: admin.name,
          role: admin.role,
          permissions: admin.permissions,
          comment: admin.comment,
          source: admin.source,
          in_list: admin.inList,
          skip_reason: admin.skipReason,
        })),
      };
    },
  );
};

export default serverEffectiveAdminsRoutes;
