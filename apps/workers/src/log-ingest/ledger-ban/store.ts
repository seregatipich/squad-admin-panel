import { type DatabaseClient, moderationActions, players } from '@squad/db';
import { isBanInForce } from '@squad/shared-config';
import type { EventEnvelope, PlayerConnectedPayload } from '@squad/shared-types';
import { and, eq, isNull, or, sql } from 'drizzle-orm';
import type Redis from 'ioredis';
import { claimEnforcementCooldown, enqueueKick } from '../kick-enforcement.js';

/**
 * Window in which one connect of a banned player is not kicked twice (a duplicated connect line,
 * a stream redelivery). Deliberately short: a player the game refused or kicked who reconnects a
 * few seconds later is a new attempt and must be kicked again; the 60 s kick-loop window of the
 * other enforcement handlers would let him stay in.
 */
const KICK_DEDUPE_SECONDS = 5;

/** Longest ledger reason put into the kick message. */
const KICK_REASON_MAX_CHARS = 120;

export type LedgerBanConnectOutcome =
  | { outcome: 'ignored' | 'no_match' | 'cooldown' }
  | { outcome: 'kicked' | 'kick_failed'; moderationActionId: string };

/** Builds the single-line kick reason the RCON `AdminKick` allowlist accepts. */
function kickMessage(reason: string | null): string {
  const detail = (reason ?? '')
    .replace(/[\r\n\0]+/g, ' ')
    .trim()
    .slice(0, KICK_REASON_MAX_CHARS);
  return detail ? `Banned: ${detail}` : 'Banned';
}

/**
 * Kicks a connecting player who has a panel ban in force on this server that lives only in the
 * published ban list (`context.enforced_via = 'remote_list'`).
 *
 * Such a ban is not a line in `Bans.cfg`: the game applies it at its next list fetch (a match
 * start), so a player who reconnects before that, or after a match start whose fetch failed (the
 * game then loads 0 bans, issue #196 S6), would walk in. This handler is the join-time safety net
 * for exactly that gap. It never writes a ledger row (the ban already has one); the kick is
 * visible in the RCON journal.
 *
 * "In force" is {@link isBanInForce}, the same rule the published list uses.
 *
 * @param db - panel database
 * @param redis - Redis, for the short dedupe window and the RCON queue
 * @param input - the server and the event; any event type but `player.connected` is ignored
 * @returns `kicked` or `kick_failed` with the ledger row that caused it, `no_match` when the
 *   player has no such ban, `cooldown` while a kick of the same player on this server less than 5 s ago holds the window
 */
export async function handleLedgerBanConnect(
  db: DatabaseClient,
  redis: Redis,
  { serverId, event }: { serverId: string; event: EventEnvelope },
): Promise<LedgerBanConnectOutcome> {
  if (event.type !== 'player.connected') return { outcome: 'ignored' };
  const payload = event.payload as PlayerConnectedPayload;
  const identity = or(
    eq(players.steamId64, BigInt(payload.steam_id64)),
    payload.eos_id ? eq(players.eosId, payload.eos_id) : undefined,
  );

  const candidates = await db
    .select({
      id: moderationActions.id,
      reason: moderationActions.reason,
      context: moderationActions.context,
      createdAt: moderationActions.createdAt,
    })
    .from(moderationActions)
    .innerJoin(players, eq(players.id, moderationActions.playerId))
    .where(
      and(
        eq(moderationActions.serverId, serverId),
        eq(moderationActions.actionType, 'ban'),
        isNull(moderationActions.revertedAt),
        sql`${moderationActions.context} ->> 'enforced_via' = 'remote_list'`,
        identity,
      ),
    );
  const now = Date.now();
  const ban = candidates.find((candidate) =>
    isBanInForce((candidate.context ?? {}) as Record<string, unknown>, candidate.createdAt, now),
  );
  if (!ban) return { outcome: 'no_match' };

  const target = payload.eos_id ?? payload.steam_id64;
  const cooldownKey = `ledgerban:cooldown:${serverId}:${target}`;
  if (!(await claimEnforcementCooldown(redis, cooldownKey, KICK_DEDUPE_SECONDS))) {
    return { outcome: 'cooldown' };
  }

  const kick = await enqueueKick(redis, serverId, target, kickMessage(ban.reason));
  if (!kick.enqueued) {
    // Keep the cooldown from silencing the next reconnect after a kick that never went out.
    await redis.del(cooldownKey);
    return { outcome: 'kick_failed', moderationActionId: ban.id };
  }
  return { outcome: 'kicked', moderationActionId: ban.id };
}
