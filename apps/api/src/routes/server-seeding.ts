import { serverSettings, servers } from '@squad/db/schema';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';

const serverIdParams = z.object({ id: z.guid() });

const seedingSettingsBody = z
  .object({
    seed_live_at: z.number().int().min(1).max(200).optional(),
    seed_hysteresis: z.number().int().min(0).max(50).optional(),
  })
  .refine((body) => body.seed_live_at !== undefined || body.seed_hysteresis !== undefined, {
    message: 'at least one of seed_live_at, seed_hysteresis is required',
  });

/**
 * Seeding-threshold route (SEED-1, #140): lets an admin with the `manageserver`
 * squad permission tune the thresholds of worker-rcon's seeding state machine
 * (`apps/workers/rcon/src/seeding.ts`). The write is gated on the `manageserver`
 * squad permission (Owner already has every squad permission via
 * `loadUserPermissions`). The live state itself reaches clients through the
 * server detail payload.
 */
const serverSeedingRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  fast.put(
    '/api/v1/servers/:id/seeding-settings',
    {
      schema: { params: serverIdParams, body: seedingSettingsBody },
      config: { audit: { action: 'server.seeding_settings_update', resource: 'server' } },
    },
    async (req, reply) => {
      if (!req.user) {
        reply.code(401);
        return { error: 'unauthenticated' };
      }
      if (!req.user.permissions.squadPermissions.has('manageserver')) {
        reply.code(403);
        return { error: 'forbidden', required_squad_permission: 'manageserver' };
      }

      const { id } = req.params;
      const server = await app.db.query.servers.findFirst({
        where: and(eq(servers.id, id), isNull(servers.deletedAt)),
      });
      if (!server) {
        reply.code(404);
        return { error: 'not_found' };
      }

      const currentSettings = await app.db.query.serverSettings.findFirst({
        where: eq(serverSettings.serverId, id),
      });
      if (!currentSettings) {
        reply.code(404);
        return { error: 'settings_not_found' };
      }

      const before = {
        seed_live_at: currentSettings.seedLiveAt,
        seed_hysteresis: currentSettings.seedHysteresis,
      };

      // #328: worker-rcon's live→seeding transition requires
      // `playerCount < liveAt - hysteresis`. Neither field's own bounds (1-200
      // / 0-50) rule out hysteresis >= live_at, which makes that threshold <=
      // 0 — the server can then never drop back into seeding outside the
      // seed layer, and seeding stats/notifications silently stop firing.
      const nextLiveAt = req.body.seed_live_at ?? before.seed_live_at;
      const nextHysteresis = req.body.seed_hysteresis ?? before.seed_hysteresis;
      if (nextHysteresis >= nextLiveAt) {
        reply.code(400);
        return { error: 'hysteresis_must_be_below_live_at' };
      }

      const updateSet: Partial<typeof serverSettings.$inferInsert> = {};
      if (req.body.seed_live_at !== undefined) updateSet.seedLiveAt = req.body.seed_live_at;
      if (req.body.seed_hysteresis !== undefined) {
        updateSet.seedHysteresis = req.body.seed_hysteresis;
      }

      await app.db.update(serverSettings).set(updateSet).where(eq(serverSettings.serverId, id));

      const after = {
        seed_live_at: updateSet.seedLiveAt ?? before.seed_live_at,
        seed_hysteresis: updateSet.seedHysteresis ?? before.seed_hysteresis,
      };

      req.auditSnapshots = { before, after };

      return { server_id: id, ...after };
    },
  );
};

export default serverSeedingRoutes;
