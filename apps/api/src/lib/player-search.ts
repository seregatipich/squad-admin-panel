import { type SQL, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

/** Largest value of Postgres `bigint`; a longer digit string is no SteamID64. */
const PG_BIGINT_MAX = 9_223_372_036_854_775_807n;

/**
 * Escapes the LIKE wildcards `%` and `_` (and the escape character itself)
 * so user input is matched literally inside a `%…%` pattern.
 *
 * @param value - Raw search text.
 * @returns The text with `\`, `%` and `_` backslash-escaped.
 */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * Builds an exact SteamID64 match that can use the `steam_id64` btree index.
 *
 * Comparing `steam_id64::text = $1` casts the column and forces a scan of
 * every player row (#40, finding #1328); this compares the column to a
 * `bigint` parameter instead, and only when the query is a digit string that
 * fits in `bigint` — anything else can never equal a SteamID64, so it
 * renders as `false`.
 *
 * @param column - The `steam_id64` column (for a raw SQL alias, pass an
 *   `sql` fragment such as sql`p.steam_id64`).
 * @param query - The trimmed search text.
 * @returns A boolean SQL expression.
 */
export function steamId64Equals(column: AnyPgColumn | SQL, query: string): SQL {
  if (!/^\d{1,19}$/.test(query)) return sql`false`;
  const value = BigInt(query);
  if (value > PG_BIGINT_MAX) return sql`false`;
  return sql`${column} = ${value.toString()}::bigint`;
}

/**
 * Predicate: `idColumn` is the id of a player matched by `text` as a
 * normalised-name substring (current name or any past name), an exact
 * SteamID64 or an exact EOS id.
 *
 * Written as `id = ANY(ARRAY(<one indexed lookup per kind> UNION ...))` rather
 * than an `OR` of the four conditions with a correlated `EXISTS` on the name
 * history: an `OR` cannot use the trigram and unique indexes, so a term that
 * matches nothing (or little) scanned every player (254 ms for the list and
 * 1.1 s for its count on 100k players), where the union is a few indexed
 * lookups (6 ms and 5 ms). The price is that a term matching most players
 * builds the whole id array first (26 ms against 96 ms for such a term).
 *
 * @param idColumn - The player id to test: a column or an `sql` fragment such
 *   as sql`p.id`.
 * @param text - Trimmed search text; normalised for the name lookups and used
 *   as is for the SteamID64 comparison.
 * @param namePattern - The `%…%` LIKE pattern built from the normalised name.
 * @param eosId - The value compared to `eos_id`.
 * @returns A boolean SQL expression.
 */
export function playerSearchMatch(
  idColumn: AnyPgColumn | SQL,
  text: string,
  namePattern: string,
  eosId: string,
): SQL {
  return sql`${idColumn} = ANY(ARRAY(
    SELECT sp.id FROM players sp WHERE sp.canonical_name_normalized LIKE ${namePattern}
    UNION
    SELECT sp.id FROM players sp WHERE ${steamId64Equals(sql`sp.steam_id64`, text)}
    UNION
    SELECT sp.id FROM players sp WHERE sp.eos_id = ${eosId}
    UNION
    SELECT h.player_id FROM player_name_history h WHERE h.name_normalized LIKE ${namePattern}
  ))`;
}
