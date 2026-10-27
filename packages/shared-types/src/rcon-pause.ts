import { z } from 'zod';

/**
 * The operator pause of worker-rcon for one server (#194): a time-boxed request that the worker
 * holds no RCON connection to the server, so another client (a maintenance tool, a manual console)
 * can use a host that allows a single RCON connection without being displaced in turn.
 *
 * The pause lives in the Redis key {@link rconPauseKey}. The key's own TTL is the deadline, so a
 * forgotten pause cannot outlive {@link RCON_PAUSE_MAX_MINUTES} even if a reader forgets to compare
 * the time; the value carries what the panel shows. The API writes it, `worker-rcon` reads it on
 * every reconcile pass and publishes the state `paused` in `rcon:status:<server id>`.
 */

/** Hard cap of one pause, in minutes. The API refuses more; the worker clamps a hand-edited key to it. */
export const RCON_PAUSE_MAX_MINUTES = 240;

/** Default length of a pause when the operator names none, in minutes. */
export const RCON_PAUSE_DEFAULT_MINUTES = 30;

/** Redis key of the pause of one server. */
export function rconPauseKey(serverId: string): string {
  return `rcon:pause:${serverId}`;
}

/**
 * Redis pub/sub channel the API publishes a server id on after it sets or lifts a pause, so
 * `worker-rcon` applies it within a second instead of at the next 15 s reconcile pass. Only a
 * speed-up: the reconcile pass reads the key regardless, and an expiring pause needs no message.
 */
export const RCON_PAUSE_CHANNEL = 'rcon:pause:changed';

/** The stored pause.`until` is epoch milliseconds. */
export const rconPauseSchema = z.object({
  until: z.number().int().positive(),
  set_at: z.number().int().positive(),
  by_player_id: z.string().nullable(),
  by_name: z.string().nullable(),
  reason: z.string().max(200).nullable(),
});
export type RconPause = z.infer<typeof rconPauseSchema>;

/**
 * Parses a raw `rcon:pause:<server id>` value into the pause that is in force at `now`.
 *
 * @param raw - What `GET` returned.
 * @param now - Epoch milliseconds to judge expiry and the cap against.
 * @returns The pause, with `until` clamped to `now` plus {@link RCON_PAUSE_MAX_MINUTES}; `null` when
 *   the key is missing, is not a valid pause or has already ended. A reader never throws on a
 *   hand-edited entry.
 */
export function parseRconPause(raw: string | null | undefined, now: number): RconPause | null {
  if (!raw) return null;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = rconPauseSchema.safeParse(json);
  if (!parsed.success) return null;
  const until = Math.min(parsed.data.until, now + RCON_PAUSE_MAX_MINUTES * 60_000);
  if (until <= now) return null;
  return { ...parsed.data, until };
}
