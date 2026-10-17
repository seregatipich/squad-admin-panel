import { type SQL, sql } from 'drizzle-orm';

/**
 * SQL condition for a genuine teamkill row of `combat_events`: flagged as a teamkill and not
 * inflicted by the player on themselves.
 *
 * Rows written before the store resolved self-damage (before 2026-09-28) carry `is_teamkill` for a
 * player who hit themselves, so every reader of the flag has to exclude `attacker = victim` itself
 * (#195). Use this fragment instead of reading `is_teamkill` directly;
 * `test/teamkill-predicate.regression.test.ts` fails when a route reads the flag without it.
 *
 * @param alias - The alias of the `combat_events` table in the query, for example `ce`.
 * @returns A parenthesised boolean expression.
 */
export function genuineTeamkill(alias: string): SQL {
  const column = (name: string) => sql`${sql.identifier(alias)}.${sql.identifier(name)}`;
  return sql`(${column('is_teamkill')} AND ${column('attacker_player_id')} IS DISTINCT FROM ${column('victim_player_id')})`;
}
