import { seedSubscriptions, servers } from '@squad/db';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { idParam } from '../lib/id-param.js';
import { requestUser } from '../lib/request-user.js';

const SEED_CHANNELS = ['email', 'webpush'] as const;

const subscriptionBody = z.object({
  channel: z.enum(SEED_CHANNELS),
  enabled: z.boolean(),
});

/**
 * Per-player seed-alert subscriptions: the list behind the seed-notifications
 * settings page and the per-server channel toggle. The alerts themselves are
 * fanned out by `notifySeedSubscribers` (`@squad/db`) when worker-rcon sees a
 * server start seeding.
 */
const serverSeedNotificationRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  fast.get(
    '/api/v1/seed-subscriptions',
    { config: { permissions: ['server:view'], audit: false } },
    async (req) => {
      const rows = await app.db
        .select({
          server_id: seedSubscriptions.serverId,
          server_name: servers.displayName,
          channel: seedSubscriptions.channel,
        })
        .from(seedSubscriptions)
        .innerJoin(servers, eq(servers.id, seedSubscriptions.serverId))
        .where(
          and(eq(seedSubscriptions.playerId, requestUser(req).playerId), isNull(servers.deletedAt)),
        );
      return { subscriptions: rows };
    },
  );

  fast.put(
    '/api/v1/servers/:id/seed-subscription',
    {
      schema: { params: idParam, body: subscriptionBody },
      config: {
        permissions: ['server:view'],
        audit: { action: 'seed.subscription.update', resource: 'server' },
      },
    },
    async (req, reply) => {
      const server = await app.db.query.servers.findFirst({
        where: and(eq(servers.id, req.params.id), isNull(servers.deletedAt)),
      });
      if (!server) return reply.code(404).send({ error: 'not_found' });

      const values = {
        playerId: requestUser(req).playerId,
        serverId: req.params.id,
        channel: req.body.channel,
      };
      if (req.body.enabled) {
        await app.db.insert(seedSubscriptions).values(values).onConflictDoNothing();
      } else {
        await app.db
          .delete(seedSubscriptions)
          .where(
            and(
              eq(seedSubscriptions.playerId, values.playerId),
              eq(seedSubscriptions.serverId, values.serverId),
              eq(seedSubscriptions.channel, values.channel),
            ),
          );
      }
      req.auditSnapshots = { after: { channel: req.body.channel, enabled: req.body.enabled } };
      return { server_id: req.params.id, channel: req.body.channel, enabled: req.body.enabled };
    },
  );
};

export default serverSeedNotificationRoutes;
