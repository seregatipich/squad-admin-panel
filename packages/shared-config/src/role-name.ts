/**
 * Squad `ListPlayers` role-strings are faction-scoped kit identifiers, e.g.
 * `USA_Rifleman_01`, `IMF_SL_01`, `INS_Medic`. The numeric suffix is a
 * loadout variant (not a distinct kit) and the leading faction token varies
 * per faction (USA, RGF, IMF, ADF, PLA, WPMC, PLANMC, ...) while the underlying
 * kit is the same across factions. The faction is read as the first token
 * instead of being checked against a list, so a faction added by a Squad update
 * keeps accruing kit time. This module strips both so `player_kit_time` can key
 * on a single faction-agnostic kit name.
 */

const FACTION_TOKEN = /^[A-Z]{2,8}$/;

const NUMERIC_SUFFIX = /^\d+$/;

/**
 * Normalize a raw Squad role-string into a faction-agnostic kit name.
 *
 * Strips the leading faction token (2 to 8 upper-case letters, e.g. `USA`,
 * `IMF`, `PLANMC`) and any trailing numeric loadout-variant suffix (e.g. `_01`),
 * leaving the shared kit identifier (`Rifleman`, `SL`, `Medic`, ...).
 *
 * @param rawRole - The raw `Role:` field from `ListPlayers` (or `null`/`undefined`
 *   for a player without a role, e.g. between spawns).
 * @returns The normalized kit name, or `null` when `rawRole` is null/empty, its
 *   first token is not a faction token (for example `Unarmed`, or a lower-case
 *   prefix), or no kit segment is left after stripping.
 */
export function normalizeRoleName(rawRole: string | null | undefined): string | null {
  if (!rawRole) return null;
  const trimmed = rawRole.trim();
  if (trimmed.length === 0) return null;

  const parts = trimmed.split('_').filter((part) => part.length > 0);
  if (parts.length < 2) return null;

  const [faction, ...rest] = parts as [string, ...string[]];
  if (!FACTION_TOKEN.test(faction)) return null;

  while (rest.length > 1 && NUMERIC_SUFFIX.test(rest[rest.length - 1] as string)) {
    rest.pop();
  }
  if (rest.length === 0 || NUMERIC_SUFFIX.test(rest[0] as string)) return null;

  return rest.join('_');
}
