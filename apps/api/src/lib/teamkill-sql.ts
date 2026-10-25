import { type SQL, sql } from 'drizzle-orm';

/**
 * SQL condition for a genuine teamkill row of `combat_events`: flagged as a teamkill, a death or a
 * wound (not a damage tick), and not inflicted by the player on themselves.
 *
 * `is_teamkill` means "attacker and victim share a team", so `ActualDamage` rows of splash on
 * teammates carry it too although the game recorded no kill; SquadJS counts a teamkill only on a
 * wound for the same reason (#271).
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
  return sql`(${column('is_teamkill')} AND ${column('event_type')} IN ('death', 'wound') AND ${column('attacker_player_id')} IS DISTINCT FROM ${column('victim_player_id')})`;
}
