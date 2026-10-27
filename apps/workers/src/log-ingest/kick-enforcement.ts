/**
 * The steps the connect-time enforcement handlers share (banned IP, banned
 * name, external ban): a per-identity cooldown, kick-loop escalation, the
 * best-effort RCON kick and the `*.matched` event announcement. Each handler
 * keeps its own matching, escalation policy and ledger row; only the mechanics
 * live here so a fix reaches all three.
 */
import type { DatabaseClient } from '@squad/db';
import {
  dispatchRconCommand,
  type EventEnvelope,
  type RconDispatchLabel,
  summarizeRconDispatch,
} from '@squad/shared-types';
import type Redis from 'ioredis';
import { persistEventEnvelope } from './event-store.js';
import { publish } from './publish.js';

/** No two enforcements for the same identity and rule within this window (kick-loop prevention). */
const COOLDOWN_SECONDS = 60;
/** Rolling window over which repeated kicks of the same player are counted for escalation. */
const ESCALATION_WINDOW_SECONDS = 600;
/** The kick after this many within the window counts as escalated. */
const ESCALATION_KICK_THRESHOLD = 3;
const LIVE_BUS_CHANNEL = 'live-bus';
/** How long a connect-time kick waits for worker-rcon's result before it is recorded as pending. */
const KICK_RESULT_WAIT_MS = 2_500;

/**
 * Takes the enforcement cooldown for `key`.
 *
 * @param seconds - How long the claim holds; defaults to the 60 s kick-loop window. A handler
 *   whose target must be kicked again on every reconnect passes a short dedupe window instead.
 * @returns `true` when this call took it, `false` while an earlier enforcement still holds it.
 */
export async function claimEnforcementCooldown(
  redis: Redis,
  key: string,
  seconds = COOLDOWN_SECONDS,
): Promise<boolean> {
  return Boolean(await redis.set(key, '1', 'EX', seconds, 'NX'));
}

/**
 * Counts one more kick of an identity inside the escalation window.
 *
 * INCR and EXPIRE NX travel in one MULTI so a crash between them cannot leave
 * a counter without a TTL, which would pin the player as escalated forever.
 *
 * @param kicksKey - The identity's kick counter key.
 * @returns `true` when the kick exceeds the threshold and must be skipped or downgraded.
 */
export async function countKickAndCheckEscalation(
  redis: Redis,
  kicksKey: string,
): Promise<boolean> {
  const counted = await redis
    .multi()
    .incr(kicksKey)
    .expire(kicksKey, ESCALATION_WINDOW_SECONDS, 'NX')
    .exec();
  return Number(counted?.[0]?.[1]) > ESCALATION_KICK_THRESHOLD;
}

/**
 * Takes back the count {@link countKickAndCheckEscalation} added for a kick that never ran (a
 * command dropped before the game, a game rejection, a queue fault), so a failing worker-rcon
 * cannot push a player over the threshold and downgrade the next real kick to an alert.
 * The escalation decision itself stays where it was: the count is taken before the kick so
 * concurrent connects still see each other's attempts, and is only compensated afterwards.
 *
 * A counter that expired in between would drop below zero and lose its TTL, so a non-positive
 * result deletes the key.
 *
 * @param kicksKey - The identity's kick counter key.
 */
export async function releaseKickCount(
  redis: Pick<Redis, 'decr' | 'del'>,
  kicksKey: string,
): Promise<void> {
  if ((await redis.decr(kicksKey)) <= 0) await redis.del(kicksKey);
}

/** What became of a connect-time kick; see {@link enqueueKick}. */
export interface KickResult {
  /**
   * `true` when the kick was queued and is not known to have failed: the worker answered without
   * a rejection, or has not answered yet. `false` for a queue fault, a command dropped before it
   * reached the game (after one retry) and a kick the game rejected.
   */
  enqueued: boolean;
  /** Final state of the dispatch, recorded in the ledger as `kick_outcome`. */
  outcome: RconDispatchLabel;
}

/**
 * Queues an `AdminKick` for worker-rcon and reads the outcome. A command that was dropped before
 * reaching the game (stale, client not connected) is re-sent once under a derived request id; an
 * unanswered or ambiguous one is never re-sent. A failure never aborts the caller: the hit is
 * still recorded, just without a kick.
 *
 * @param target - EOS id or SteamID64 to kick.
 * @param message - Kick reason shown to the player.
 * @param waitMs - How long to wait for each attempt's result.
 */
export async function enqueueKick(
  redis: Pick<Redis, 'xadd' | 'get'>,
  serverId: string,
  target: string,
  message: string,
  waitMs = KICK_RESULT_WAIT_MS,
): Promise<KickResult> {
  const dispatch = await dispatchRconCommand(
    redis,
    serverId,
    { command: 'AdminKick', args: [target, message], source: 'worker:log-ingest:kick-enforcement' },
    { waitMs },
  );
  const outcome = summarizeRconDispatch(dispatch);
  return {
    enqueued: outcome === 'pending' || outcome === 'replied' || outcome === 'indeterminate',
    outcome,
  };
}

/**
 * Records an enforcement event: persists it, publishes it to the event stream
 * and pushes a frame to the live bus. Each step is best-effort and independent,
 * because the kick has already happened and a failing log must not undo it.
 *
 * @param event - The `*.matched` envelope.
 * @param liveData - Payload of the live-bus frame, whose `type` and `ts` come from `event`.
 */
export async function announceEnforcementEvent(
  db: DatabaseClient,
  redis: Redis,
  event: EventEnvelope,
  liveData: Record<string, unknown>,
): Promise<void> {
  await persistEventEnvelope(db, event).catch(() => undefined);
  await publish(redis, event).catch(() => undefined);
  await redis
    .publish(LIVE_BUS_CHANNEL, JSON.stringify({ type: event.type, ts: event.ts, data: liveData }))
    .catch(() => undefined);
}
