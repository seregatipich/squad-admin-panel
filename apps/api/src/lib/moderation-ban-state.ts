import type { DatabaseClient } from '@squad/db';
import { isBanInForce, resolveBanExpiry } from '@squad/shared-config';
import { sql } from 'drizzle-orm';
import { uuidArrayParam } from './sql-params.js';

/** Whether a player is currently banned through the panel's own ledger. */
export interface ModerationBanState {
  /** At least one `ban` row is neither reverted nor expired. */
  active: boolean;
  /** At least one of those active rows has no expiry at all. */
  permanent: boolean;
}

/**
 * The single "is this player moderation-banned" rule shared by the alt candidate
 * engine and the pre-ban alt warning.
 *
 * Only `action_type = 'ban'` rows count (`unban`, `external_ban_kick`,
 * `ban_source.*` and other types merely containing "ban" do not), until
 * `reverted_at` is set or the expiry passes. The expiry is derived from
 * `context.expires_at` or, for older rows, from `context.ban_length` and the row's `created_at`
 * (`isBanInForce` of `@squad/shared-config`, the rule every ledger-ban reader shares).
 *
 * @param db - The database client.
 * @param playerIds - Players to evaluate; players with no ban row are absent
 *   from the result.
 * @returns Ban state keyed by player id, for players with an active ban only.
 */
export async function loadModerationBanStates(
  db: DatabaseClient,
  playerIds: readonly string[],
): Promise<Map<string, ModerationBanState>> {
  const states = new Map<string, ModerationBanState>();
  if (playerIds.length === 0) return states;

  const rows = await db.execute<{
    player_id: string;
    context: Record<string, unknown> | null;
    created_at: Date | string;
  }>(sql`
    SELECT player_id, context, created_at
    FROM moderation_actions
    WHERE player_id = ANY(${uuidArrayParam(playerIds)})
      AND action_type = 'ban'
      AND reverted_at IS NULL
  `);

  const now = new Date();
  for (const row of rows) {
    const context = row.context ?? {};
    const createdAt = new Date(row.created_at);
    if (!isBanInForce(context, createdAt, now.getTime())) continue;
    const state = states.get(row.player_id) ?? { active: true, permanent: false };
    if (resolveBanExpiry(context, createdAt) === null) state.permanent = true;
    states.set(row.player_id, state);
  }
  return states;
}
