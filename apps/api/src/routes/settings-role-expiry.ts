import type { DatabaseClient } from '@squad/db';
import {
  ROLE_EXPIRY_DEFAULT_WINDOWS_DAYS,
  type RoleExpirySettingsRow,
  roleExpirySettings,
} from '@squad/db/schema';
import {
  ROLE_EXPIRY_WINDOW_DAYS_MAX,
  ROLE_EXPIRY_WINDOW_DAYS_MIN,
  ROLE_EXPIRY_WINDOWS_MAX_COUNT,
  type RoleExpirySettingsResponse,
} from '@squad/shared-types';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AuditTransaction } from '../lib/audit.js';
import { auditRequestInTransaction } from '../lib/request-audit.js';
import { requestUser } from '../lib/request-user.js';

const SINGLETON_ID = 1;

const putBody = z
  .object({
    windows_days: z
      .array(z.number().int().min(ROLE_EXPIRY_WINDOW_DAYS_MIN).max(ROLE_EXPIRY_WINDOW_DAYS_MAX))
      .min(1)
      .max(ROLE_EXPIRY_WINDOWS_MAX_COUNT)
      .optional(),
    warn_in_game: z.boolean().optional(),
  })
  .refine((value) => value.windows_days !== undefined || value.warn_in_game !== undefined, {
    message: 'empty_update',
  });

function serialize(row: RoleExpirySettingsRow | null): RoleExpirySettingsResponse {
  if (!row) {
    return {
      windows_days: [...ROLE_EXPIRY_DEFAULT_WINDOWS_DAYS],
      warn_in_game: true,
      updated_at: null,
      updated_by_player_id: null,
    };
  }
  return {
    windows_days: row.windowsDays,
    warn_in_game: row.warnInGame,
    updated_at: row.updatedAt.toISOString(),
    updated_by_player_id: row.updatedByPlayerId,
  };
}

/**
 * Role-expiry reminder settings (#252): the windows (days before a timed role expires) at which
 * `worker-role-expirer` reminds admins and queues the player's warning, and whether
 * `worker-log-ingest` sends that warning in game. Both workers read the `role_expiry_settings`
 * singleton on every pass, so a save takes effect on their next tick.
 *
 * `GET /api/v1/settings/role-expiry` needs `user:view` (the `/vips` page reads the windows);
 * `PUT` needs `user:manage_roles` and writes the row and its audit entry in one transaction.
 * Without a row both return the defaults (`[7, 3, 1]`, warn in game).
 */
const settingsRoleExpiryRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  async function loadSettings(
    db: DatabaseClient | AuditTransaction = app.db,
  ): Promise<RoleExpirySettingsRow | null> {
    const rows = await db
      .select()
      .from(roleExpirySettings)
      .where(eq(roleExpirySettings.id, SINGLETON_ID))
      .limit(1);
    return rows[0] ?? null;
  }

  fast.get(
    '/api/v1/settings/role-expiry',
    { config: { permissions: ['user:view'], audit: false } },
    async () => serialize(await loadSettings()),
  );

  fast.put(
    '/api/v1/settings/role-expiry',
    {
      schema: { body: putBody },
      config: {
        permissions: ['user:manage_roles'],
        audit: { action: 'role_expiry.settings.update', resource: 'role_expiry_settings' },
      },
    },
    async (req, reply) => {
      const before = serialize(await loadSettings());
      const updates: Partial<typeof roleExpirySettings.$inferInsert> = {
        updatedByPlayerId: requestUser(req).playerId,
        updatedAt: new Date(),
      };
      if (req.body.windows_days !== undefined) updates.windowsDays = req.body.windows_days;
      if (req.body.warn_in_game !== undefined) updates.warnInGame = req.body.warn_in_game;

      return app.db.transaction(async (tx) => {
        await tx
          .insert(roleExpirySettings)
          .values({ id: SINGLETON_ID, ...updates })
          .onConflictDoUpdate({ target: roleExpirySettings.id, set: updates });

        const after = serialize(await loadSettings(tx));
        req.auditSnapshots = { targetId: String(SINGLETON_ID), before, after };
        await auditRequestInTransaction(tx, req, reply);
        return after;
      });
    },
  );
};

export default settingsRoleExpiryRoutes;
