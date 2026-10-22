import { type DatabaseClient, events, moderationActions } from '@squad/db';
import { isBanInForce, isValidBanLength } from '@squad/shared-config';
import { banObservedPayload } from '@squad/shared-types';
import { and, eq, isNull, sql } from 'drizzle-orm';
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

/** What an operator adopts: a ban the game logged, or a `Bans.cfg` line only the file shows. */
export type AdoptBanTarget =
  | {
      kind: 'observation';
      /** `events.event_id` of the `ban.observed` event, as the effective-bans view reports it. */
      observationEventId: string;
    }
  | {
      kind: 'file_line';
      /** The line as the effective-bans view reports it (`file_line`): id and unix expiry. */
      id: string;
      expiryUnix: number;
    };

export interface AdoptBanParams {
  serverId: string;
  target: AdoptBanTarget;
  actorPlayerId: string;
  reason: string;
  now: Date;
}

/**
 * Turns an unmanaged ban (one the game's log or the server's `Bans.cfg` shows and no ledger row
 * explains) into a ledger row, so the panel owns it from then on: it counts as an active ban on
 * the player card, is published in the remote ban list, and can be reverted like any other ban.
 *
 * Nothing is sent to the game and no game file is touched: the game already enforces the ban, and
 * the row records that it was written to `Bans.cfg` by the game (`enforced_via = 'bans_cfg'`), so
 * reverting it removes the file line. The row carries the expiry the game logged or the line holds
 * (`context.expires_at`) and `context.source = 'adopted'`. A logged ban links its observation
 * (`context.game_observed_event_id`, which also removes the ban from the unmanaged list) and names
 * the log's admin and source in `context.adopted_from`; a file line records
 * `adopted_from.source = 'bans_cfg'` and takes the time the file read first showed it as
 * `context.game_observed_at`, which is what makes the ban `enforced`. The line itself explains
 * itself from then on: a ledger row of the player in force leaves it out of the unmanaged list. A
 * line the file once held and lost is not adopted: it is no longer in the file. Only an explicit
 * operator call creates the row; log-ingest and the observer never do.
 *
 * Concurrent calls for one player on one server (the same line or observation twice, two lines of
 * the player, a logged ban and a line) are serialised by a transaction-scoped advisory lock keyed
 * by server and player, and a recheck inside it, so they create one row.
 *
 * @param db - The database client.
 * @param params - Server, what to adopt, actor, reason and reference time.
 * @returns The new ledger row, or the reason the target cannot be adopted.
 */
export async function adoptUnmanagedBan(
  db: DatabaseClient,
  params: AdoptBanParams,
): Promise<AdoptBanResult> {
  const { serverId, target } = params;
  const observationEventId = target.kind === 'observation' ? target.observationEventId : null;
  const isLinked = sql`${moderationActions.context} ->> 'game_observed_event_id' = ${observationEventId}`;

  if (observationEventId !== null) {
    const [alreadyLinked] = await db
      .select({ id: moderationActions.id })
      .from(moderationActions)
      .where(and(eq(moderationActions.actionType, 'ban'), isLinked))
      .limit(1);
    if (alreadyLinked) return { ok: false, error: 'already_adopted' };
  }

  const { entries } = await loadEffectiveBans(db, serverId, params.now, {
    unmanagedFileLimit: Number.POSITIVE_INFINITY,
  });
  const unmanaged = entries.find((entry) =>
    target.kind === 'observation'
      ? entry.state === 'unmanaged' && entry.observationEventId === target.observationEventId
      : entry.state === 'unmanaged' &&
        entry.lineInFile === true &&
        entry.fileLine?.id === target.id &&
        entry.fileLine.expiryUnix === target.expiryUnix,
  );
  if (!unmanaged) return { ok: false, error: 'unmanaged_ban_not_found' };
  const { playerId } = unmanaged;
  if (!playerId) return { ok: false, error: 'player_unknown' };
  if (entries.some((entry) => entry.provenance === 'panel' && entry.playerId === playerId)) {
    return { ok: false, error: 'ledger_ban_exists' };
  }

  let context: Record<string, unknown>;
  if (target.kind === 'observation') {
    const [event] = await db
      .select({ payload: events.payload })
      .from(events)
      .where(and(eq(events.eventId, target.observationEventId), eq(events.serverId, serverId)))
      .limit(1);
    const observed = banObservedPayload.safeParse(event?.payload);
    if (!observed.success) return { ok: false, error: 'unmanaged_ban_not_found' };
    const { interval, admin_label: adminLabel, source } = observed.data;
    context = {
      ban_length: isValidBanLength(interval) ? interval : '0',
      expires_at: unmanaged.expiresAt?.toISOString() ?? null,
      target: unmanaged.eosId,
      enforced_via: 'bans_cfg',
      source: 'adopted',
      game_observed_event_id: target.observationEventId,
      game_observed_at: unmanaged.observedAt?.toISOString() ?? null,
      adopted_from: { admin_label: adminLabel, source, interval },
    };
  } else {
    const remainingSeconds = unmanaged.expiresAt
      ? Math.max(1, Math.ceil((unmanaged.expiresAt.getTime() - params.now.getTime()) / 1000))
      : null;
    context = {
      ban_length: remainingSeconds === null ? '0' : `${remainingSeconds}s`,
      expires_at: unmanaged.expiresAt?.toISOString() ?? null,
      target: target.id,
      enforced_via: 'bans_cfg',
      source: 'adopted',
      game_observed_at: unmanaged.observedAt?.toISOString() ?? null,
      adopted_from: { admin_label: null, source: 'bans_cfg', interval: null },
    };
  }

  const lockKey = `adopt-ban:${serverId}:${playerId}`;
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`);
    if (target.kind === 'observation') {
      const [raced] = await tx
        .select({ id: moderationActions.id })
        .from(moderationActions)
        .where(and(eq(moderationActions.actionType, 'ban'), isLinked))
        .limit(1);
      if (raced) return { ok: false, error: 'already_adopted' } as const;
    }
    const heldBans = await tx
      .select({ context: moderationActions.context, createdAt: moderationActions.createdAt })
      .from(moderationActions)
      .where(
        and(
          eq(moderationActions.serverId, serverId),
          eq(moderationActions.playerId, playerId),
          eq(moderationActions.actionType, 'ban'),
          isNull(moderationActions.revertedAt),
        ),
      );
    const inForce = heldBans.some((ban) =>
      isBanInForce(
        (ban.context ?? {}) as Record<string, unknown>,
        ban.createdAt,
        params.now.getTime(),
      ),
    );
    if (inForce) return { ok: false, error: 'ledger_ban_exists' } as const;

    const [row] = await tx
      .insert(moderationActions)
      .values({
        playerId,
        serverId,
        actionType: 'ban',
        authorPlayerId: params.actorPlayerId,
        reason: params.reason,
        context,
      })
      .returning({ id: moderationActions.id });
    if (!row) throw new Error('adopted ban insert returned no row');
    return { ok: true, moderationActionId: row.id, playerId } as const;
  });
}
