import { SOLDIER_PAWN_ROLE_IDS } from './soldier-roles.js';

export { SOLDIER_PAWN_ROLE_IDS };

/** {@link SOLDIER_PAWN_ROLE_IDS} by the lower-cased pawn class, for classes as the log prints them. */
const ROLES_BY_PAWN: ReadonlyMap<string, readonly string[]> = new Map(
  Object.entries(SOLDIER_PAWN_ROLE_IDS).map(([pawn, roles]) => [pawn.toLowerCase(), roles]),
);

/**
 * The role ids a soldier pawn class can stand for (`BP_Soldier_ADF_MachineGunner` is `ADF_MachineGunner_01` … `_04` or
 * `ADF_Raider_01`); empty for a class the client build does not name.
 *
 * @param pawn - soldier pawn class without `_C` and the instance number, any case
 * @returns the role ids of that pawn
 */
export function rolesOfSoldierPawn(pawn: string): readonly string[] {
  return ROLES_BY_PAWN.get(pawn.toLowerCase()) ?? [];
}

/**
 * The kit stored for the attacker or the victim of a combat line (`combat_events.attacker_kit`,
 * `victim_kit`). The log names the soldier pawn the player last spawned as; the live roster names the
 * role a few seconds late. The pawn settles the time, the roster settles a pawn shared by several roles:
 *
 * - the roster role, when the pawn is unknown or the role is one of the pawn's roles;
 * - the pawn's only role, when it has one;
 * - otherwise the pawn class itself, which the web UI shows as "one of these kits";
 * - `null` when neither is known.
 *
 * @param pawn - the soldier pawn class from the last possess line of the player, or `null`
 * @param rosterRole - the player's `role` in the live roster, or `null`
 * @returns a role id (`RU_Medic_01`), a pawn class (`BP_Soldier_ADF_MachineGunner`) or `null`
 */
export function resolveKit(pawn: string | null, rosterRole: string | null): string | null {
  if (!pawn) return rosterRole;
  const roles = rolesOfSoldierPawn(pawn);
  if (roles.length === 0) return rosterRole ?? pawn;
  const rosterMatch = rosterRole
    ? roles.find((role) => role.toLowerCase() === rosterRole.toLowerCase())
    : undefined;
  if (rosterMatch) return rosterMatch;
  if (roles.length === 1) return roles[0] as string;
  return pawn;
}
