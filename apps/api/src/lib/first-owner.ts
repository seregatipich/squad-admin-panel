import type { DatabaseClient } from '@squad/db';
import { panelMeta, players, roles } from '@squad/db/schema';
import { and, eq, sql } from 'drizzle-orm';

export type ClaimResult = 'claimed' | 'already_claimed' | 'no_owner_role' | 'setup_token_required';

/** The one bridge call the claim needs: writing the informational host sentinel. */
export interface SentinelBridge {
  fileAtomicWrite(args: { path: string; content: string; mode?: number }): Promise<unknown>;
}

const SENTINEL_PATH = '/var/lib/squad-panel/.first-owner-claimed';

/**
 * Promotes the player to Owner when the panel has none yet.
 *
 * Without a proven setup claim (the one-time `PANEL_SETUP_TOKEN`, see
 * `lib/setup-claim.ts`) nobody is promoted, so whoever reaches a fresh panel
 * first cannot take it over.
 *
 * @param setupAuthorized - Whether this login carries a spent setup claim.
 * @returns `claimed` when the player became Owner, `already_claimed` when an
 *   Owner exists, `setup_token_required` when the panel is unclaimed but the
 *   login did not prove the setup token, and `no_owner_role` when the system
 *   roles were never seeded.
 */
export async function claimFirstOwner(
  db: DatabaseClient,
  bridge: SentinelBridge,
  playerId: string,
  steamId64: bigint | null,
  setupAuthorized: boolean,
): Promise<ClaimResult> {
  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('panel_first_owner'))`);

    const meta = await tx.select().from(panelMeta).where(eq(panelMeta.id, 1)).limit(1);
    if (meta[0]?.firstOwnerClaimed) return 'already_claimed' as const;

    const ownerRoleRows = await tx
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.name, 'Owner'), eq(roles.isSystemRole, true)))
      .limit(1);
    const ownerRoleId = ownerRoleRows[0]?.id;
    if (!ownerRoleId) return 'no_owner_role' as const;

    const ownerExists = await tx
      .select({ id: players.id })
      .from(players)
      .where(eq(players.roleId, ownerRoleId))
      .limit(1);
    if (ownerExists.length > 0) {
      await tx.update(panelMeta).set({ firstOwnerClaimed: true }).where(eq(panelMeta.id, 1));
      return 'already_claimed' as const;
    }

    if (!setupAuthorized) return 'setup_token_required' as const;

    await tx
      .update(players)
      .set({ roleId: ownerRoleId, roleExpiresAt: null, roleComment: null })
      .where(eq(players.id, playerId));
    await tx.update(panelMeta).set({ firstOwnerClaimed: true }).where(eq(panelMeta.id, 1));
    return 'claimed' as const;
  });

  if (result === 'claimed') {
    try {
      await bridge.fileAtomicWrite({
        path: SENTINEL_PATH,
        content: JSON.stringify({
          player_id: playerId,
          steam_id64: steamId64 ? String(steamId64) : null,
          claimed_at: new Date().toISOString(),
        }),
      });
    } catch {
      // sentinel write failure is non-fatal — DB is the source of truth.
    }
  }
  return result;
}
