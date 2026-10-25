import { z } from 'zod';

/** Smallest reminder window, in days before a role expires. */
export const ROLE_EXPIRY_WINDOW_DAYS_MIN = 1;
/** Largest reminder window, in days before a role expires. */
export const ROLE_EXPIRY_WINDOW_DAYS_MAX = 90;
/** Most reminder windows one setting may hold. */
export const ROLE_EXPIRY_WINDOWS_MAX_COUNT = 10;

/**
 * Body of GET/PUT `/api/v1/settings/role-expiry` (server `serialize()`): when
 * `worker-role-expirer` reminds a holder of a timed role, and whether
 * `worker-log-ingest` also warns the player in game. The web UI parses the
 * response with `safeParse`; unknown extra keys are stripped, which keeps
 * additive server changes compatible with older web bundles.
 */
export const roleExpirySettingsResponse = z.object({
  windows_days: z.array(z.number()),
  warn_in_game: z.boolean(),
  updated_at: z.string().nullable(),
  updated_by_player_id: z.string().nullable(),
});
export type RoleExpirySettingsResponse = z.infer<typeof roleExpirySettingsResponse>;
