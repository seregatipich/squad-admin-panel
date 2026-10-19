import type { DatabaseClient } from '@squad/db';
import { sql } from 'drizzle-orm';
import { parseBanLengthToExpiry } from './banlist-publish.js';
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
 * `context.ban_length` and the row's `created_at` with the `AdminBan` grammar the
 * banlist publisher uses, because every ban writer records `ban_length` while
 * only some record `expires_at`.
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
    ban_length: string | null;
    created_at: Date | string;
  }>(sql`
    SELECT player_id, context ->> 'ban_length' AS ban_length, created_at
    FROM moderation_actions
    WHERE player_id = ANY(${uuidArrayParam(playerIds)})
      AND action_type = 'ban'
      AND reverted_at IS NULL
  `);

  const now = new Date();
  for (const row of rows) {
    const expiresAt = parseBanLengthToExpiry(row.ban_length, new Date(row.created_at));
    if (expiresAt !== null && expiresAt.getTime() <= now.getTime()) continue;
    const state = states.get(row.player_id) ?? { active: true, permanent: false };
    if (expiresAt === null) state.permanent = true;
    states.set(row.player_id, state);
  }
  return states;
}

/**
 * Whether an account-ban ledger row still binds the game: it is permanent, or its expiry lies in
 * the future. The expiry is `context.expires_at` when the row records the key, otherwise it is
 * derived from `context.ban_length` and the row's creation time (older rows have no
 * `expires_at`). An unparseable `expires_at` counts as in force, so a damaged row never lets
 * an unban skip its file check.
 *
 * Unlike {@link loadModerationBanStates}, this reads `expires_at` first: the unban and the drift
 * report compare the ledger with the lines the game wrote, whose absolute expiry the row records.
 *
 * @param context - The row's `moderation_actions.context`.
 * @param createdAt - The row's `created_at`.
 * @param now - The reference time, epoch milliseconds.
 */
export function isBanInForce(
  context: Readonly<Record<string, unknown>>,
  createdAt: Date,
  now: number,
): boolean {
  const expiresAt =
    'expires_at' in context
      ? context.expires_at
      : parseBanLengthToExpiry(
          typeof context.ban_length === 'string' ? context.ban_length : null,
          createdAt,
        )?.toISOString();
  if (typeof expiresAt !== 'string') return true;
  const expiry = Date.parse(expiresAt);
  return Number.isNaN(expiry) || expiry > now;
}
