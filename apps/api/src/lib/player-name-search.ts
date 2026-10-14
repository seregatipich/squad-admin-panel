import { playerNameHistory, players } from '@squad/db/schema';
import { normalizePlayerName } from '@squad/shared-config';
import { type SQL, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { containsPattern } from './sql-like.js';

/**
 * SQL predicate: `column` holds the id of a player whose current name or any
 * name in their history contains `query` — the one nickname search the chat
 * archive, event journal, votes and combat-event routes share.
 *
 * The query goes through `normalizePlayerName`, like the stored
 * `canonical_name_normalized`/`name_normalized` columns, so a search typed with a
 * clan tag or doubled spaces (`[TAG]  Nick`) still matches.
 *
 * The matching ids stay in a subquery instead of being bound one parameter per
 * id, which on a large database exceeded Postgres' 65 535 bind-parameter limit.
 * It is an `= ANY(ARRAY(...))`, evaluated once into an array the filtered table's
 * player index probes, rather than an `IN (subquery)` semi-join: for a name
 * shared by thousands of players the planner picked a nested loop over the whole
 * feed (1.4 s vs 0.16 s on 2M combat rows), and for a rare name both take the
 * same few milliseconds. The substring `LIKE` is served by the `gin_trgm_ops`
 * indexes on both columns (migration `0126_player_search_and_report_indexes`)
 * for queries of three or more characters.
 *
 * @param column - The player-id column to filter (e.g. `chatMessages.playerId`); a
 *   `text` column such as `events.actor_id` is compared with the ids cast to text.
 * @param query - The raw search text from the request.
 * @returns The predicate, or `null` when the query is blank after normalisation.
 */
export function playerNameMatch(column: AnyPgColumn, query: string): SQL | null {
  const normalized = normalizePlayerName(query);
  if (normalized.length === 0) return null;
  const pattern = containsPattern(normalized);
  const asText = column.getSQLType() !== 'uuid';
  const playerId = asText ? sql`${players.id}::text` : sql`${players.id}`;
  const historyPlayerId = asText
    ? sql`${playerNameHistory.playerId}::text`
    : sql`${playerNameHistory.playerId}`;
  return sql`${column} = ANY(ARRAY(
    SELECT ${playerId} FROM ${players}
    WHERE ${players.canonicalNameNormalized} LIKE ${pattern}
    UNION
    SELECT ${historyPlayerId} FROM ${playerNameHistory}
    WHERE ${playerNameHistory.nameNormalized} LIKE ${pattern}
  ))`;
}
