import type { DatabaseClient } from '@squad/db';
import {
  type EconomySettingsRow,
  economySettings,
  type PrivilegeCostCatalog,
} from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AuditTransaction } from '../lib/audit.js';
import { invalidateEconomySettingsCache, loadEconomySettings } from '../lib/economy-settings.js';
import { auditRequestInTransaction } from '../lib/request-audit.js';
import { requestUser } from '../lib/request-user.js';

const SINGLETON_ID = 1;
const COEFFICIENT_MAX = 1000;
const PRIVILEGE_DAYS_MAX = 3650;
const PRIVILEGE_PRICE_MAX = 100_000_000;
const PRIVILEGE_COSTS_MAX_ENTRIES = 50;
const VIP_EXPIRY_WINDOW_DAYS_MIN = 1;
const VIP_EXPIRY_WINDOW_DAYS_MAX = 90;
const VIP_EXPIRY_WINDOWS_MAX_COUNT = 10;

const DEFAULT_SETTINGS = {
  k_online: 1,
  k_boost: 2,
  economy_enabled: false,
  privilege_costs: {} as PrivilegeCostCatalog,
  vip_expiry_windows_days: [7, 3, 1] as number[],
  vip_expiry_warn_in_game: true,
} as const;

const coefficient = z.number().min(0).max(COEFFICIENT_MAX);
const privilegeCost = z.object({
  days: z.number().int().min(1).max(PRIVILEGE_DAYS_MAX),
  price: z.number().int().min(0).max(PRIVILEGE_PRICE_MAX),
});
// No API, worker or web screen reads this catalog yet, so the field is
// kept for response compatibility but bounded: an unbounded record would bloat
// the row and every audit snapshot up to the 1 MB body limit.
const privilegeCosts = z
  .record(z.string().min(1).max(64), privilegeCost)
  .refine((catalog) => Object.keys(catalog).length <= PRIVILEGE_COSTS_MAX_ENTRIES, {
    message: 'too_many_privilege_costs',
  });

const putBody = z
  .object({
    k_online: coefficient.optional(),
    k_boost: coefficient.optional(),
    economy_enabled: z.boolean().optional(),
    privilege_costs: privilegeCosts.optional(),
    vip_expiry_windows_days: z
      .array(z.number().int().min(VIP_EXPIRY_WINDOW_DAYS_MIN).max(VIP_EXPIRY_WINDOW_DAYS_MAX))
      .min(1)
      .max(VIP_EXPIRY_WINDOWS_MAX_COUNT)
      .optional(),
    vip_expiry_warn_in_game: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'empty_update' });

interface EconomySettingsView {
  k_online: number;
  k_boost: number;
  economy_enabled: boolean;
  privilege_costs: PrivilegeCostCatalog;
  vip_expiry_windows_days: number[];
  vip_expiry_warn_in_game: boolean;
  updated_at: string | null;
  updated_by_player_id: string | null;
}

function serialize(row: EconomySettingsRow | null): EconomySettingsView {
  if (!row) return { ...DEFAULT_SETTINGS, updated_at: null, updated_by_player_id: null };
  return {
    k_online: row.kOnline,
    k_boost: row.kBoost,
    economy_enabled: row.economyEnabled,
    privilege_costs: row.privilegeCosts,
    vip_expiry_windows_days: row.vipExpiryWindowsDays,
    vip_expiry_warn_in_game: row.vipExpiryWarnInGame,
    updated_at: row.updatedAt.toISOString(),
    updated_by_player_id: row.updatedByPlayerId,
  };
}

const settingsEconomyRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  async function loadSettings(
    db: DatabaseClient | AuditTransaction = app.db,
  ): Promise<EconomySettingsRow | null> {
    const rows = await db
      .select()
      .from(economySettings)
      .where(eq(economySettings.id, SINGLETON_ID))
      .limit(1);
    return rows[0] ?? null;
  }

  fast.get(
    '/api/v1/settings/economy',
    { config: { permissions: ['player:view'], audit: false } },
    async () => {
      return serialize(await loadEconomySettings(app.db));
    },
  );

  fast.put(
    '/api/v1/settings/economy',
    {
      schema: { body: putBody },
      config: { audit: { action: 'economy.settings.update', resource: 'economy_settings' } },
    },
    async (req, reply) => {
      if (!requestUser(req).permissions.canManageEconomy) {
        return reply.code(403).send({ error: 'forbidden', required: 'can_manage_economy' });
      }
      const actorId = requestUser(req).playerId;

      const before = serialize(await loadSettings());
      const body = req.body;
      const updates: Partial<typeof economySettings.$inferInsert> = {
        updatedByPlayerId: actorId,
        updatedAt: new Date(),
      };
      if (body.k_online !== undefined) updates.kOnline = body.k_online;
      if (body.k_boost !== undefined) updates.kBoost = body.k_boost;
      if (body.economy_enabled !== undefined) updates.economyEnabled = body.economy_enabled;
      if (body.privilege_costs !== undefined) updates.privilegeCosts = body.privilege_costs;
      if (body.vip_expiry_windows_days !== undefined) {
        updates.vipExpiryWindowsDays = body.vip_expiry_windows_days;
      }
      if (body.vip_expiry_warn_in_game !== undefined) {
        updates.vipExpiryWarnInGame = body.vip_expiry_warn_in_game;
      }

      const saved = await app.db.transaction(async (tx) => {
        await tx
          .insert(economySettings)
          .values({ id: SINGLETON_ID, ...updates })
          .onConflictDoUpdate({ target: economySettings.id, set: updates });

        const after = serialize(await loadSettings(tx));

        req.auditSnapshots = { targetId: String(SINGLETON_ID), before, after };
        await auditRequestInTransaction(tx, req, reply);

        return after;
      });
      // Readers (`/me`, the economy routes) serve the settings from a cache.
      invalidateEconomySettingsCache(app.db);
      return saved;
    },
  );
};

export default settingsEconomyRoutes;
