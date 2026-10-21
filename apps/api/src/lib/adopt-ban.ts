import { type DatabaseClient, events, moderationActions } from '@squad/db';
import { isValidBanLength } from '@squad/shared-config';
import { banObservedPayload } from '@squad/shared-types';
import { and, eq, sql } from 'drizzle-orm';
import { loadEffectiveBans } from './effective-bans.js';

export type AdoptBanError =
  /** No unmanaged ban of this server is backed by that observation (unknown, lapsed, undone, or another server's). */
  | 'unmanaged_ban_not_found'
  /** A ledger row already explains that observation. */
  | 'already_adopted'
  /** The panel has no player row for the ids the game logged; adoption never creates players. */
  | 'player_unknown'
  /** The player already has a ban in force on this server in the ledger. */
  | 'ledger_ban_exists';

export type AdoptBanResult =
  | { ok: true; moderationActionId: string; playerId: string }
  | { ok: false; error: AdoptBanError };

export interface AdoptBanParams {
  serverId: string;
  /** `events.event_id` of the `ban.observed` event, as the effective-bans view reports it. */
  observationEventId: string;
  actorPlayerId: string;
  reason: string;
  now: Date;
}

/**
 * Turns an unmanaged ban (one the game's log shows and no ledger row explains) into a ledger row,
 * so the panel owns it from then on: it counts as an active ban on the player card, is published in
 * the remote ban list, and can be reverted like any other ban.
 *
 * Nothing is sent to the game and no game file is touched: the game already enforces the ban, and
 * the row records that it was written to `Bans.cfg` by the game (`enforced_via = 'bans_cfg'`), so
 * reverting it removes the file line. The row carries the expiry the game logged
 * (`context.expires_at`), links the observation (`context.game_observed_event_id`, which also
 * removes the ban from the unmanaged list) and names the log's admin and source in
 * `context.adopted_from`. Only an explicit operator call creates it; log-ingest never does.
 *
 * Concurrent calls for one observation are serialised by a transaction-scoped advisory lock and a
 * recheck, so a double submit creates one row.
 *
 * @param db - The database client.
 * @param params - Server, observation, actor, reason and reference time.
 * @returns The new ledger row, or the reason the observation cannot be adopted.
 */
export async function adoptUnmanagedBan(
  db: DatabaseClient,
  params: AdoptBanParams,
): Promise<AdoptBanResult> {
  const { serverId, observationEventId } = params;
  const isLinked = sql`${moderationActions.context} ->> 'game_observed_event_id' = ${observationEventId}`;

  const [alreadyLinked] = await db
    .select({ id: moderationActions.id })
    .from(moderationActions)
    .where(and(eq(moderationActions.actionType, 'ban'), isLinked))
    .limit(1);
  if (alreadyLinked) return { ok: false, error: 'already_adopted' };

  const { entries } = await loadEffectiveBans(db, serverId, params.now);
  const unmanaged = entries.find(
    (entry) => entry.state === 'unmanaged' && entry.observationEventId === observationEventId,
  );
  if (!unmanaged) return { ok: false, error: 'unmanaged_ban_not_found' };
  const { playerId } = unmanaged;
  if (!playerId) return { ok: false, error: 'player_unknown' };
  if (entries.some((entry) => entry.provenance === 'panel' && entry.playerId === playerId)) {
    return { ok: false, error: 'ledger_ban_exists' };
  }

  const [event] = await db
    .select({ payload: events.payload })
    .from(events)
    .where(and(eq(events.eventId, observationEventId), eq(events.serverId, serverId)))
    .limit(1);
  const observed = banObservedPayload.safeParse(event?.payload);
  if (!observed.success) return { ok: false, error: 'unmanaged_ban_not_found' };
  const { interval, admin_label: adminLabel, source } = observed.data;

  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended('adopt-ban:' || ${observationEventId}, 0))`,
    );
    const [raced] = await tx
      .select({ id: moderationActions.id })
      .from(moderationActions)
      .where(and(eq(moderationActions.actionType, 'ban'), isLinked))
      .limit(1);
    if (raced) return { ok: false, error: 'already_adopted' } as const;

    const [row] = await tx
      .insert(moderationActions)
      .values({
        playerId,
        serverId,
        actionType: 'ban',
        authorPlayerId: params.actorPlayerId,
        reason: params.reason,
        context: {
          ban_length: isValidBanLength(interval) ? interval : '0',
          expires_at: unmanaged.expiresAt?.toISOString() ?? null,
          target: unmanaged.eosId,
          enforced_via: 'bans_cfg',
          source: 'adopted',
          game_observed_event_id: observationEventId,
          game_observed_at: unmanaged.observedAt?.toISOString() ?? null,
          adopted_from: {
            admin_label: adminLabel,
            source,
            interval,
          },
        },
      })
      .returning({ id: moderationActions.id });
    if (!row) throw new Error('adopted ban insert returned no row');
    return { ok: true, moderationActionId: row.id, playerId } as const;
  });
}
