import { z } from 'zod';

/**
 * Redis caches `worker-rcon` keeps per server (`rcon:status`, `rcon:roster`,
 * `rcon:squads`; the writer is `apps/workers/src/rcon/supervisor/status-publisher.ts`)
 * and the tolerant readers other services use. A reader never throws on a
 * missing, expired or hand-edited entry: it gets `null` and treats the server
 * as offline or unknown.
 */

/** Redis key of the status blob for one server (5 minute TTL). */
export function rconStatusKey(serverId: string): string {
  return `rcon:status:${serverId}`;
}

/** Redis key of the roster blob for one server (90 second TTL). */
export function rconRosterKey(serverId: string): string {
  return `rcon:roster:${serverId}`;
}

/** Redis key of the squad list for one server (90 second TTL). */
export function rconSquadsKey(serverId: string): string {
  return `rcon:squads:${serverId}`;
}

/**
 * The part of the `rcon:status:<server id>` blob the readers rely on. The
 * writer adds more fields (`ts`, `squad_count`, `next_layer`, `tickrate_rt`, ...),
 * which stay untouched here. Every field is optional: a connecting or
 * disconnected server carries only `state` and a reason. `state` is `connected`, `connecting`,
 * `disconnected` or, while an operator pause is in force (#194), `paused`; a reader that branches on
 * `connected` treats any other value as "no connection", which is right for a paused server too.
 */
export const rconStatusCache = z.looseObject({
  state: z.string().optional(),
  current_map: z.string().optional(),
  player_count: z.number().nullable().optional(),
  public_queue: z.number().nullable().optional(),
  /** `paused` only: ISO deadline of the operator pause (#194). */
  until: z.string().optional(),
  /** `paused` only: display name of the operator who paused. */
  by_name: z.string().nullable().optional(),
  /** `paused` only: the reason the operator gave. */
  reason: z.string().nullable().optional(),
});
export type RconStatusCache = z.infer<typeof rconStatusCache>;

const rconRosterCachePlayer = z.looseObject({
  steam_id64: z.string().nullable().optional(),
  eos_id: z.string().nullable().optional(),
});

export const rconRosterCache = z.looseObject({
  players: z.array(rconRosterCachePlayer).optional(),
});
export type RconRosterCache = z.infer<typeof rconRosterCache>;

function parseJsonCache<Schema extends z.ZodType>(
  schema: Schema,
  raw: string | null | undefined,
): z.infer<Schema> | null {
  if (!raw) return null;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = schema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

/**
 * Parses a raw `rcon:status:<server id>` value.
 *
 * @param raw - What `GET` returned.
 * @returns The status, or `null` when the key is missing, is not JSON or has a wrongly typed field.
 */
export function parseRconStatusCache(raw: string | null | undefined): RconStatusCache | null {
  return parseJsonCache(rconStatusCache, raw);
}

/**
 * Parses a raw `rcon:roster:<server id>` value.
 *
 * @param raw - What `GET` returned.
 * @returns The roster, or `null` when the key is missing, is not JSON or has a wrongly typed field.
 */
export function parseRconRosterCache(raw: string | null | undefined): RconRosterCache | null {
  return parseJsonCache(rconRosterCache, raw);
}
