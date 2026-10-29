/**
 * Shared `AdminBan` duration syntax (see `buildAdminBanCommand` in
 * `apps/workers/src/rcon/commands.ts`): a bare number of days, or a number followed by a unit
 * suffix (`s`/`m`/`h`/`d`/`w`/`M`/`y`). A bare `0` means permanent.
 *
 * Both capture groups (amount, unit) are exposed for callers that resolve the duration (see
 * {@link parseBanLengthToExpiry}). The pattern is the grammar
 * only: use {@link isValidBanLength} to validate input, which also refuses a zero amount with a
 * unit.
 */
export const BAN_LENGTH_PATTERN = /^(\d+)([smhdwMy])?$/;

/**
 * Longest ban, in days, that still counts as temporary for permissions: a ban that expires later
 * than this many days after it is issued requires `mod:ban_perm` like a permanent one
 * (`requiredModerationPermission` in `apps/api/src/lib/moderation-permission.ts`). The validator
 * ({@link isValidBanLength}) does not enforce it, so owners can still issue longer bans.
 */
export const MAX_TEMPORARY_BAN_DAYS = 365;

/**
 * True when `value` (after trimming) is a ban length a caller may submit: it matches
 * {@link BAN_LENGTH_PATTERN} and is not a zero amount with a unit (`0h`, `0d`, …). Permanent is
 * spelled as the bare `0`; a zero with a unit is what a cleared custom-duration field produces, and
 * `AdminBan` (and `parseBanLengthToExpiry`) would read it as permanent, so it is refused rather
 * than silently turning a typo into a permanent ban.
 *
 * @param value - The submitted `ban_length`.
 * @returns Whether the value is an acceptable ban length.
 */
export function isValidBanLength(value: string): boolean {
  const match = BAN_LENGTH_PATTERN.exec(value.trim());
  if (!match) return false;
  return !(Number(match[1]) === 0 && match[2] !== undefined);
}

/**
 * Milliseconds per `AdminBan` duration unit. Exported so the SQL prefilter in
 * `apps/api/src/routes/public-banlist.ts` computes expiry with exactly the same table.
 */
export const BAN_LENGTH_UNIT_MILLISECONDS = {
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
  // Calendar-approximate, matching the RCON worker's "M"/"y" convention.
  M: 2_592_000_000,
  y: 31_536_000_000,
} as const satisfies Readonly<Record<string, number>>;

type BanLengthUnit = keyof typeof BAN_LENGTH_UNIT_MILLISECONDS;

/**
 * Resolves a Squad `AdminBan` duration string (see `buildAdminBanCommand` in
 * `apps/workers/src/rcon/commands.ts`) to an absolute expiry `Date`, or
 * `null` for a permanent ban.
 *
 * Grammar: a bare number of days, or a number followed by a unit suffix
 * (`s`/`m`/`h`/`d`/`w`/`M`/`y`); `0` (with or without a unit) means
 * permanent. A missing, empty, or malformed value, and a duration too long
 * to represent as a `Date`, is also treated as permanent — this matches `AdminBan`'s own `'0'` default and errs on the
 * side of not under-publishing an enforcement action.
 */
export function parseBanLengthToExpiry(
  banLength: string | null | undefined,
  issuedAt: Date,
): Date | null {
  const trimmed = (banLength ?? '').trim();
  if (trimmed.length === 0) return null;

  const match = BAN_LENGTH_PATTERN.exec(trimmed);
  if (!match) return null;

  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount === 0) return null;

  // The pattern admits only the units of the table above.
  const unit = (match[2] ?? 'd') as BanLengthUnit;
  const expiry = new Date(issuedAt.getTime() + amount * BAN_LENGTH_UNIT_MILLISECONDS[unit]);
  // A duration past the Date range (e.g. '300000y') yields an Invalid Date, which
  // `expiresAt > now` reads as "already expired"; treat it as permanent.
  if (Number.isNaN(expiry.getTime())) return null;
  return expiry;
}

/**
 * When a ledger ban (`moderation_actions`, `action_type = 'ban'`) stops binding the game.
 *
 * `context.expires_at` wins when the row records the key (`null` there means permanent): the
 * panel's ban writer stores the absolute expiry, and an adopted or edited ban may carry one that
 * differs from `ban_length` + `created_at`. Rows written before that key existed fall back to
 * `context.ban_length` and the row's creation time. A value that cannot be read (a damaged
 * `expires_at`) resolves to permanent, so a damaged row never lets a ban silently lapse.
 *
 * @param context - The row's `moderation_actions.context`.
 * @param createdAt - The row's `created_at`.
 * @returns The expiry, or `null` for a permanent ban.
 */
export function resolveBanExpiry(
  context: Readonly<Record<string, unknown>>,
  createdAt: Date,
): Date | null {
  if ('expires_at' in context) {
    if (typeof context.expires_at !== 'string') return null;
    const parsed = new Date(context.expires_at);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return parseBanLengthToExpiry(
    typeof context.ban_length === 'string' ? context.ban_length : null,
    createdAt,
  );
}

/**
 * The one rule for "is this ledger ban in force": the row is permanent, or its expiry
 * ({@link resolveBanExpiry}) lies after `now`. Every place that asks whether a panel ban still
 * binds the game uses it (the published ban lists, the unban, the player-card lists, the alt
 * warnings, the join-time kick, the effective-bans view), so they cannot disagree about an
 * expired temporary ban, which never gets a `reverted_at`. The caller still excludes reverted
 * rows (`reverted_at IS NULL`).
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
  const expiresAt = resolveBanExpiry(context, createdAt);
  return expiresAt === null || expiresAt.getTime() > now;
}
