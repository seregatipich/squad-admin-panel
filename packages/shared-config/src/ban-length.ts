/**
 * Shared `AdminBan` duration syntax (see `buildAdminBanCommand` in
 * `apps/workers/src/rcon/commands.ts`): a bare number of days, or a number
 * followed by a unit suffix (`s`/`m`/`h`/`d`/`w`/`M`/`y`). A bare `0` means
 * permanent.
 *
 * Both capture groups (amount, unit) are exposed for callers that need to
 * resolve the duration (see `parseBanLengthToExpiry` in
 * `apps/api/src/lib/banlist-publish.ts`); `.test()` works the same whether or
 * not the caller only needs validation. The pattern is the grammar only: use
 * {@link isValidBanLength} to validate input, which also refuses a zero amount
 * with a unit.
 */
export const BAN_LENGTH_PATTERN = /^(\d+)([smhdwMy])?$/;

/**
 * True when `value` (after trimming) is a ban length a caller may submit: it
 * matches {@link BAN_LENGTH_PATTERN} and is not a zero amount with a unit
 * (`0h`, `0d`, …). Permanent is spelled as the bare `0`; a zero with a unit is
 * what a cleared custom-duration field produces, and `AdminBan` (and
 * `parseBanLengthToExpiry`) would read it as permanent, so it is refused
 * rather than silently turning a typo into a permanent ban.
 *
 * @param value - The submitted `ban_length`.
 * @returns Whether the value is an acceptable ban length.
 */
export function isValidBanLength(value: string): boolean {
  const match = BAN_LENGTH_PATTERN.exec(value.trim());
  if (!match) return false;
  return !(Number(match[1]) === 0 && match[2] !== undefined);
}
