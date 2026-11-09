import type { DatabaseClient } from '@squad/db';
import { moderationActions, players } from '@squad/db/schema';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { BAN_LENGTH_UNIT_MILLISECONDS, type ModerationBanRow } from './banlist-publish.js';

const author = alias(players, 'banlist_author');
const banLength = sql`btrim(${moderationActions.context} ->> 'ban_length')`;
const banLengthAmount = sql`substring(${banLength} from '^([0-9]+)')::numeric`;
const banLengthUnitMs = sql`CASE substring(${banLength} from '[smhdwMy]$') ${sql.join(
  Object.entries(BAN_LENGTH_UNIT_MILLISECONDS).map(
    ([unit, ms]) => sql`WHEN ${sql.raw(`'${unit}'`)} THEN ${sql.raw(String(ms))}`,
  ),
  sql` `,
)} ELSE ${sql.raw(String(BAN_LENGTH_UNIT_MILLISECONDS.d))} END`;

/**
 * Mirrors `resolveBanExpiry` for rows that record `context.expires_at`: a timestamp in the exact
 * form `Date#toISOString` writes (`2026-10-21T12:00:00.000Z`) that is not after `now`. That form
 * sorts like time, so the comparison is on text and cannot fail on a damaged value; any other
 * value is never treated as expired in SQL, so the row is loaded and `isBanInForce` decides.
 */
const expiredByTimestamp = (now: Date) => sql`(
  jsonb_typeof(${moderationActions.context} -> 'expires_at') = 'string'
  AND (${moderationActions.context} ->> 'expires_at') ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]\\.[0-9]{3}Z$'
  AND (${moderationActions.context} ->> 'expires_at') <= ${now.toISOString()}::text
)`;

/**
 * Loads the unreverted `ban` rows that can still be published at `now`.
 *
 * Temporary bans that already expired are dropped in SQL — they never get a
 * `reverted_at`, so without this prefilter every request loaded the whole ban
 * history. The predicate mirrors `isBanInForce` (`@squad/shared-config`): the
 * recorded `context.expires_at` when the row has that key, otherwise the same
 * `ban_length` grammar and unit table as `parseBanLengthToExpiry`. A value it
 * cannot parse is kept and left to `buildBanlistEntries`, which stays the
 * authority on what is published. `numeric` arithmetic keeps absurdly long
 * durations from overflowing.
 *
 * @param db - The database client.
 * @param now - The reference time.
 * @param serverId - When set, only the bans issued on that server
 *   (`moderation_actions.server_id`), for a token bound to one server; omitted, the bans of
 *   every server.
 */
export async function loadPublishableBanRows(
  db: DatabaseClient,
  now: Date,
  serverId?: string,
): Promise<ModerationBanRow[]> {
  const expiredByLength = sql`(
    ${banLength} ~ '^[0-9]+[smhdwMy]?$'
    AND ${banLengthAmount} > 0
    AND ${banLengthAmount} * ${banLengthUnitMs}
      <= extract(epoch FROM (${now.toISOString()}::timestamptz - ${moderationActions.createdAt})) * 1000
  )`;
  const expired = sql`(CASE WHEN jsonb_exists(${moderationActions.context}, 'expires_at')
    THEN ${expiredByTimestamp(now)} ELSE ${expiredByLength} END)`;
  const rows = await db
    .select({
      playerId: players.id,
      steamId64: players.steamId64,
      eosId: players.eosId,
      nickname: players.canonicalName,
      reason: moderationActions.reason,
      context: moderationActions.context,
      createdAt: moderationActions.createdAt,
      revertedAt: moderationActions.revertedAt,
      authorName: author.canonicalName,
      authorSystemLabel: moderationActions.authorSystemLabel,
    })
    .from(moderationActions)
    .innerJoin(players, eq(players.id, moderationActions.playerId))
    .leftJoin(author, eq(author.id, moderationActions.authorPlayerId))
    .where(
      and(
        eq(moderationActions.actionType, 'ban'),
        isNull(moderationActions.revertedAt),
        serverId ? eq(moderationActions.serverId, serverId) : undefined,
        sql`NOT coalesce(${expired}, false)`,
      ),
    );
  return rows.map((row) => ({
    playerId: row.playerId,
    steamId64: row.steamId64 != null ? String(row.steamId64) : null,
    eosId: row.eosId,
    nickname: row.nickname,
    reason: row.reason,
    context: (row.context ?? {}) as Record<string, unknown>,
    issuedAt: row.createdAt,
    revertedAt: row.revertedAt,
    admin: row.authorName ?? row.authorSystemLabel,
  }));
}
