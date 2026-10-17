import { classifyRconReply, type RconReplyCode } from '@squad/shared-types';
import type Redis from 'ioredis';

/**
 * Helpers for the live-roster actions an operator triggers from the player and squad cards
 * (team change, remove from squad, disband). The game answers these commands with plain text and
 * worker-rcon reports `ok: true` for any reply the socket delivered, so the API reads the text.
 */

/**
 * Oldest roster / squad snapshot an action is still decided on. The worker refreshes both every
 * 2 s by default, so a snapshot older than this means the worker is lagging or gone, and the card
 * the operator clicked on cannot be trusted to still describe the game.
 */
export const SQUAD_ACTION_SNAPSHOT_MAX_AGE_MS = 10_000;

/**
 * How long a second team change of the same player is refused after one was queued. The game's
 * `AdminForceTeamChange*` flips the player to the other team instead of moving them to a named
 * one, so a double click or a second operator inside the roster refresh window would flip the
 * player straight back.
 */
export const TEAM_CHANGE_LOCK_MS = 5_000;

export type SquadReplyCode = RconReplyCode;

export type SquadReplyVerdict = { ok: true } | { ok: false; code: SquadReplyCode };

/**
 * Reads the game's text answer to a squad action with the shared reply classifier
 * (`classifyRconReply`, game v10.6.2 failure texts). A reply that is no known rejection counts as
 * success here: for a click-and-see action the game's success wording is not part of any contract
 * the panel relies on, and the audit snapshot keeps the raw text.
 *
 * @param reply - The `response` worker-rcon stored for the command.
 * @returns `{ ok: true }` unless the text is one of the game's known rejections.
 */
export function classifySquadActionReply(reply: string): SquadReplyVerdict {
  const verdict = classifyRconReply(reply);
  return verdict.verdict === 'rejected' ? { ok: false, code: verdict.code } : { ok: true };
}

/**
 * Whether a cached snapshot's `polled_at` is recent enough to act on.
 *
 * @param polledAt - ISO timestamp from the snapshot.
 * @param now - Clock in epoch ms; injectable for tests.
 */
export function isSnapshotFresh(polledAt: string, now: number = Date.now()): boolean {
  const polled = Date.parse(polledAt);
  return !Number.isNaN(polled) && now - polled <= SQUAD_ACTION_SNAPSHOT_MAX_AGE_MS;
}

function teamChangeLockKey(serverId: string, eosId: string): string {
  return `squad-action:team-change:${serverId}:${eosId}`;
}

/**
 * Claims the right to flip one player's team. Atomic (`SET NX PX`), so of two concurrent requests
 * exactly one gets `true`.
 */
export async function acquireTeamChangeLock(
  redis: Redis,
  serverId: string,
  eosId: string,
): Promise<boolean> {
  const result = await redis.set(
    teamChangeLockKey(serverId, eosId),
    '1',
    'PX',
    TEAM_CHANGE_LOCK_MS,
    'NX',
  );
  return result === 'OK';
}

/** Frees the lock after a failure that provably sent nothing to the game, so a retry is not refused. */
export async function releaseTeamChangeLock(
  redis: Redis,
  serverId: string,
  eosId: string,
): Promise<void> {
  await redis.del(teamChangeLockKey(serverId, eosId));
}
