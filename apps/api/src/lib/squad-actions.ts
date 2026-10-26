import { classifyRconReply, type RconActionOutcome, type RconReplyCode } from '@squad/shared-types';
import type Redis from 'ioredis';
import {
  parseStoredRoster,
  parseStoredSquads,
  type StoredRoster,
  type StoredSquads,
} from './roster.js';

/**
 * Helpers for the live-roster actions an operator triggers from the player and squad cards
 * (team change, remove from squad, disband). The game answers these commands with plain text and
 * worker-rcon reports `ok: true` for any reply the socket delivered, so the API reads the text and,
 * when the text is not the game's known success wording, the roster.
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

/**
 * What one squad action was asked to do, with the state the operator saw. The reply check and the
 * roster check both read it, so a reply or a snapshot that describes another player or squad
 * never counts for this request.
 */
export type SquadActionExpectation =
  | { action: 'team_change'; rconId: number; eosId: string; fromTeamId: number }
  | { action: 'remove_from_squad'; eosId: string; teamId: number; squadId: number }
  | {
      action: 'disband';
      teamId: number;
      squadId: number;
      name: string;
      creatorEosId: string | null;
    };

/**
 * How the game's text answer reads for the action that was sent:
 * - `rejected`: a known failure text (`code`);
 * - `success`: the game's own wording for this action, naming the player id or squad that was sent;
 * - `unrecognised`: anything else, including an empty reply. Not proof that the command took
 *   effect; the roster has to confirm it.
 */
export type SquadReplyVerdict =
  | { kind: 'rejected'; code: SquadReplyCode }
  | { kind: 'success' }
  | { kind: 'unrecognised' };

/**
 * What the panel claims about an action. `confirmed`: the game said it did it, or the roster shows
 * the effect. `unconfirmed`: the game said nothing recognisable and the roster shows no effect; the
 * command may still have run, so the operator must look before repeating it (a repeated team
 * change flips the player straight back). `rejected`: the game refused; answered as 409 / 502 and
 * never part of a 200 body.
 */
export type SquadActionOutcome = RconActionOutcome;

/**
 * Success wording captured from game v10.6.2 on Training (2026-10-20 by RCON, 2026-10-21 through
 * the panel; `apps/api/test/fixtures/squad-action-replies.json`). Line-anchored like the
 * rejections, so a player name echoed in the middle of a line cannot pass for a success, and bound
 * to the player id or squad that was sent.
 */
function successPattern(expectation: SquadActionExpectation): RegExp {
  switch (expectation.action) {
    case 'team_change':
      return new RegExp(`^\\s*Forced team change for player ${expectation.rconId}\\.`, 'm');
    case 'remove_from_squad':
      return /^\s*Player .+ was removed from squad\s*$/m;
    case 'disband':
      return new RegExp(
        `^\\s*Remote admin disbanded squad ${expectation.squadId} on team ${expectation.teamId}, named ".*"\\s*$`,
        'm',
      );
  }
}

/**
 * Reads the game's text answer to a squad action. A known rejection (`classifyRconReply`, game
 * v10.6.2 failure texts) wins; otherwise the reply is a `success` only when it is the game's own
 * wording for this action, and `unrecognised` in every other case.
 *
 * @param expectation - The action that was sent.
 * @param reply - The `response` worker-rcon stored for the command.
 */
export function classifySquadActionReply(
  expectation: SquadActionExpectation,
  reply: string,
): SquadReplyVerdict {
  const verdict = classifyRconReply(reply);
  if (verdict.verdict === 'rejected') return { kind: 'rejected', code: verdict.code };
  return successPattern(expectation).test(reply) ? { kind: 'success' } : { kind: 'unrecognised' };
}

/** The two cached snapshots a squad action is checked against; `null` when absent or unreadable. */
export interface SquadActionSnapshots {
  roster: StoredRoster | null;
  squads: StoredSquads | null;
}

/**
 * Whether the snapshots show what the action was meant to do:
 * - team change: the player is on the roster in a team other than the one they were seen in;
 * - remove from squad: the player is on the roster in the same team with no squad;
 * - disband: no squad with that number, name and creator is left in `ListSquads`.
 *
 * A player who left the server, or a snapshot that is missing, shows no effect (`false`): the
 * caller reports `unconfirmed` rather than a failure it cannot prove.
 */
export function squadActionTookEffect(
  expectation: SquadActionExpectation,
  { roster, squads }: SquadActionSnapshots,
): boolean {
  switch (expectation.action) {
    case 'team_change': {
      const player = roster?.players.find((entry) => entry.eos_id === expectation.eosId);
      return player !== undefined && player.team_id !== expectation.fromTeamId;
    }
    case 'remove_from_squad': {
      const player = roster?.players.find((entry) => entry.eos_id === expectation.eosId);
      return (
        player !== undefined && player.team_id === expectation.teamId && player.squad_id === null
      );
    }
    case 'disband':
      if (!squads) return false;
      return !squads.squads.some(
        (entry) =>
          entry.team_id === expectation.teamId &&
          entry.squad_id === expectation.squadId &&
          entry.name === expectation.name &&
          entry.creator_eos_id === expectation.creatorEosId,
      );
  }
}

/**
 * How long the API waits for the roster to show the effect of a command whose reply it could not
 * read. The worker refreshes the roster every 2 s by default, so the first snapshot after the
 * command is due within that interval; the cap keeps the whole request well under the worker's
 * 10 s command timeout.
 */
export const SQUAD_ACTION_CONFIRM_WAIT_MS = 3_000;

const CONFIRM_POLL_INTERVAL_MS = 250;

/**
 * Polls the roster / squads snapshots until one that was taken after the command was sent shows
 * its effect, or `timeoutMs` passes. A snapshot polled before `sentAtMs` is ignored: it describes
 * the game before the command. This observes the state, not the cause, so an effect somebody else
 * produced in the same window also reads as confirmed.
 *
 * @param redis - Redis holding `rcon:roster:{id}` and `rcon:squads:{id}`.
 * @param serverId - Server the command went to.
 * @param expectation - The action that was sent.
 * @param sentAtMs - Epoch ms taken just before the command was queued.
 * @param timeoutMs - How long to keep polling.
 * @returns `true` as soon as a later snapshot shows the effect.
 */
export async function awaitSquadActionEffect(
  redis: Pick<Redis, 'get'>,
  serverId: string,
  expectation: SquadActionExpectation,
  sentAtMs: number,
  timeoutMs: number = SQUAD_ACTION_CONFIRM_WAIT_MS,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  const polledAfterSend = (polledAt: string | undefined) =>
    polledAt !== undefined && Date.parse(polledAt) > sentAtMs;
  while (true) {
    const [roster, squads] = await Promise.all([
      redis.get(`rcon:roster:${serverId}`).then(parseStoredRoster, () => null),
      redis.get(`rcon:squads:${serverId}`).then(parseStoredSquads, () => null),
    ]);
    const later: SquadActionSnapshots = {
      roster: roster && polledAfterSend(roster.polled_at) ? roster : null,
      squads: squads && polledAfterSend(squads.polled_at) ? squads : null,
    };
    if (squadActionTookEffect(expectation, later)) return true;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(CONFIRM_POLL_INTERVAL_MS, remaining)),
    );
  }
}

/** Result of {@link settleSquadAction}: the outcome and what it rests on. */
export interface SettledSquadAction {
  outcome: Exclude<SquadActionOutcome, 'rejected'>;
  /** `reply` when the game said so itself, `roster` when a later snapshot showed it, else `null`. */
  confirmedBy: 'reply' | 'roster' | null;
}

/**
 * Decides `confirmed` or `unconfirmed` for an action the game did not reject. The game's own
 * success wording confirms at once; any other reply (an empty one included) waits for the roster.
 *
 * @param verdict - From {@link classifySquadActionReply}, never a rejection.
 * @param sentAtMs - Epoch ms taken just before the command was queued.
 * @param timeoutMs - Roster wait; defaults to {@link SQUAD_ACTION_CONFIRM_WAIT_MS}.
 */
export async function settleSquadAction(
  redis: Pick<Redis, 'get'>,
  serverId: string,
  expectation: SquadActionExpectation,
  verdict: Exclude<SquadReplyVerdict, { kind: 'rejected' }>,
  sentAtMs: number,
  timeoutMs?: number,
): Promise<SettledSquadAction> {
  if (verdict.kind === 'success') return { outcome: 'confirmed', confirmedBy: 'reply' };
  const seen = await awaitSquadActionEffect(redis, serverId, expectation, sentAtMs, timeoutMs);
  return seen
    ? { outcome: 'confirmed', confirmedBy: 'roster' }
    : { outcome: 'unconfirmed', confirmedBy: null };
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
