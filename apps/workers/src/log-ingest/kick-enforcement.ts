/**
 * The steps the connect-time enforcement handlers share (banned IP, banned
 * name, external ban): a per-identity cooldown, kick-loop escalation, the
 * best-effort RCON kick and the `*.matched` event announcement. Each handler
 * keeps its own matching, escalation policy and ledger row; only the mechanics
 * live here so a fix reaches all three.
 */
import type { DatabaseClient } from '@squad/db';
import { type EventEnvelope, enqueueRconCommand } from '@squad/shared-types';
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

/**
 * Takes the enforcement cooldown for `key`.
 *
 * @returns `true` when this call took it, `false` while an earlier enforcement still holds it.
 */
export async function claimEnforcementCooldown(redis: Redis, key: string): Promise<boolean> {
  return Boolean(await redis.set(key, '1', 'EX', COOLDOWN_SECONDS, 'NX'));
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
 * Queues an `AdminKick` for worker-rcon. A failure never aborts the caller: the
 * hit is still recorded, just without a kick.
 *
 * @param target - EOS id or SteamID64 to kick.
 * @param message - Kick reason shown to the player.
 * @returns `true` when the command was queued.
 */
export async function enqueueKick(
  redis: Pick<Redis, 'xadd'>,
  serverId: string,
  target: string,
  message: string,
): Promise<boolean> {
  try {
    await enqueueRconCommand(redis, serverId, { command: 'AdminKick', args: [target, message] });
    return true;
  } catch {
    return false;
  }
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
