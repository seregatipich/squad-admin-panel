import { type DatabaseClient, moderationActions, players } from '@squad/db';
import { type EventEnvelope, validatePayload } from '@squad/shared-types';
import { and, eq, gte, lte, or, sql } from 'drizzle-orm';

/**
 * How far the ledger row of a panel ban may lie from the game's `ADMIN COMMAND` line. The row is
 * written after the game answered the RCON command, so it follows the line by a moment; the rest
 * covers the clock difference between the game host and the panel.
 */
const LEDGER_MATCH_WINDOW_MS = 2 * 60_000;

/**
 * Pauses before each further attempt to find the ledger row. The panel records its ban only after
 * worker-rcon returned the game's reply, so the log line can be handled first.
 */
const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [1_000, 3_000, 6_000];

/** Candidates examined per attempt; a player rarely has more than one ban within the window. */
const MAX_CANDIDATES = 5;

export type BanObservationOutcome =
  | { outcome: 'ignored' | 'invalid_payload' | 'unknown_player' | 'unmatched' }
  | { outcome: 'linked'; moderationActionId: string };

export interface BanObservationOptions {
  /** Pauses between attempts to find the ledger row; defaults to 1 s, 3 s and 6 s. */
  retryDelaysMs?: readonly number[];
}

/**
 * Links a `ban.observed` event to the panel's own ledger row.
 *
 * The event is the observation and is already stored; this handler only decides who caused the ban.
 * The unlinked `ban` row of the same player and server that is closest in time to the log line
 * (within {@link LEDGER_MATCH_WINDOW_MS}) is the panel's ban: its `context` receives
 * `game_observed_event_id` and `game_observed_at`, which also tells that the game applied it (the
 * RCON reply alone cannot). Every other ban (an in-game admin, another tool) keeps only the event.
 * No ledger row is ever created from an observation, so a ban the panel issued cannot be recorded
 * twice and an in-game ban cannot reach the published remote ban list.
 *
 * @param db - panel database
 * @param input - the server and the event; any other event type is ignored
 * @param options - retry pauses (tests pass none)
 * @returns what was found; `unmatched` after the last attempt means no panel ban explains the line
 */
export async function handleBanObserved(
  db: DatabaseClient,
  { serverId, event }: { serverId: string; event: EventEnvelope },
  options: BanObservationOptions = {},
): Promise<BanObservationOutcome> {
  if (event.type !== 'ban.observed') return { outcome: 'ignored' };
  const validated = validatePayload('ban.observed', event.payload);
  if (!validated.ok) return { outcome: 'invalid_payload' };
  const { steam_id64: steamId64, eos_id: eosId } = validated.data;

  const known = await db
    .select({ id: players.id })
    .from(players)
    .where(or(eq(players.steamId64, BigInt(steamId64)), eq(players.eosId, eosId)))
    .limit(1);
  if (known.length === 0) return { outcome: 'unknown_player' };

  const delays = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    const pause = delays[attempt - 1];
    if (pause !== undefined) await new Promise((resolve) => setTimeout(resolve, pause));
    const linked = await linkLedgerRow(db, { serverId, steamId64, eosId, event });
    if (linked) return { outcome: 'linked', moderationActionId: linked };
  }
  return { outcome: 'unmatched' };
}

/** Claims the ledger row closest to the event, or `null` when no unlinked row is in the window. */
async function linkLedgerRow(
  db: DatabaseClient,
  params: { serverId: string; steamId64: string; eosId: string; event: EventEnvelope },
): Promise<string | null> {
  const { serverId, steamId64, eosId, event } = params;
  const observedAt = new Date(event.ts);
  const unlinked = sql`${moderationActions.context} ->> 'game_observed_event_id' IS NULL`;
  const candidates = await db
    .select({ id: moderationActions.id })
    .from(moderationActions)
    .innerJoin(players, eq(players.id, moderationActions.playerId))
    .where(
      and(
        eq(moderationActions.serverId, serverId),
        eq(moderationActions.actionType, 'ban'),
        or(eq(players.steamId64, BigInt(steamId64)), eq(players.eosId, eosId)),
        gte(moderationActions.createdAt, new Date(observedAt.getTime() - LEDGER_MATCH_WINDOW_MS)),
        lte(moderationActions.createdAt, new Date(observedAt.getTime() + LEDGER_MATCH_WINDOW_MS)),
        unlinked,
      ),
    )
    .orderBy(
      sql`abs(extract(epoch from (${moderationActions.createdAt} - ${observedAt.toISOString()}::timestamptz)))`,
    )
    .limit(MAX_CANDIDATES);

  const link = JSON.stringify({
    game_observed_event_id: event.event_id,
    game_observed_at: event.ts,
  });
  for (const candidate of candidates) {
    // The unlinked check is repeated in the UPDATE: two observations of one player must not claim
    // the same row.
    const claimed = await db
      .update(moderationActions)
      .set({ context: sql`${moderationActions.context} || ${link}::jsonb` })
      .where(and(eq(moderationActions.id, candidate.id), unlinked))
      .returning({ id: moderationActions.id });
    if (claimed[0]) return claimed[0].id;
  }
  return null;
}
