import { bannedNameRules, type DatabaseClient, moderationActions, players } from '@squad/db';
import {
  type BannedNameAction,
  type BannedNameMatchType,
  buildBannedNameKickMessage,
} from '@squad/shared-config/banned-names';
import type { EventEnvelope } from '@squad/shared-types';
import { eq, or, type SQL, sql } from 'drizzle-orm';
import type Redis from 'ioredis';
import { v7 as uuidv7 } from 'uuid';
import {
  announceEnforcementEvent,
  claimEnforcementCooldown,
  countKickAndCheckEscalation,
  enqueueKick,
  releaseKickCount,
} from '../kick-enforcement.js';
import { createPlayerWithHistory } from '../player-identity/create-player.js';
import type { BannedNameRuleCache } from './rules-cache.js';

export { buildBannedNameKickMessage };

/** Context needed to enforce banned-name rules for one player event. */
export interface HandleBannedNameEventParams {
  /** Server whose RCON stream and moderation ledger receive the action. */
  serverId: string;
  /** A `player.connected` event envelope. */
  event: EventEnvelope;
}

/** Observable result of attempting banned-name enforcement for one player event. */
export type BannedNameEventOutcome =
  | { outcome: 'ignored' }
  | { outcome: 'no_match' }
  | { outcome: 'cooldown'; ruleId: string }
  | {
      outcome: 'handled';
      playerId: string | null;
      ruleId: string;
      matchType: BannedNameMatchType;
      ruleAction: BannedNameAction;
      effectiveAction: BannedNameAction;
      escalated: boolean;
      kickEnqueued: boolean;
    };

interface BannedNameEventPayload {
  steam_id64: string;
  eos_id: string | null;
  name: string;
}

async function resolveByIdentity(
  db: DatabaseClient,
  identity: { eosId: string | null; steamId64: string | null },
): Promise<{ id: string } | null> {
  const filters: SQL[] = [];
  if (identity.eosId) filters.push(eq(players.eosId, identity.eosId));
  if (identity.steamId64) filters.push(eq(players.steamId64, BigInt(identity.steamId64)));
  if (filters.length === 0) return null;
  const rows = await db
    .select({ id: players.id })
    .from(players)
    .where(filters.length === 1 ? filters[0] : or(...filters))
    .limit(1);
  return rows[0] ?? null;
}

async function createPlayer(
  db: DatabaseClient,
  identity: { eosId: string | null; steamId64: string | null; name: string },
): Promise<string | null> {
  const created = await createPlayerWithHistory(db, identity, 'banname-worker');
  if (created) return created;
  const existing = await resolveByIdentity(db, {
    eosId: identity.eosId,
    steamId64: identity.steamId64,
  });
  return existing?.id ?? null;
}

async function resolveOrCreatePlayer(
  db: DatabaseClient,
  identity: { eosId: string | null; steamId64: string | null; name: string },
): Promise<string | null> {
  const existing = await resolveByIdentity(db, {
    eosId: identity.eosId,
    steamId64: identity.steamId64,
  });
  if (existing) return existing.id;
  return createPlayer(db, identity);
}

/**
 * BANNAME-2 enforcement for `player.connected`.
 * Matches the event's current nickname against cached active rules and, on a
 * hit, kicks (via worker-rcon) or alerts, records the moderation ledger entry,
 * and emits a `banname.matched` event plus live-bus frame.
 *
 * @param db - Database used for player resolution and enforcement records.
 * @param redis - Redis client used for cooldowns, RCON commands, and live events.
 * @param params - Server and player event to enforce.
 * @param cache - Active banned-name rule cache.
 * @returns The enforcement outcome, including the effective action on a match.
 */
export async function handleBannedNameEvent(
  db: DatabaseClient,
  redis: Redis,
  { serverId, event }: HandleBannedNameEventParams,
  cache: BannedNameRuleCache,
): Promise<BannedNameEventOutcome> {
  if (event.type !== 'player.connected') {
    return { outcome: 'ignored' };
  }
  const payload = event.payload as BannedNameEventPayload;

  const match = await cache.match(payload.name);
  if (!match) return { outcome: 'no_match' };

  // Keyed by the connect event's own identity (not the resolved player row)
  // so the cooldown gate never needs a DB roundtrip before it can bail.
  const identity = payload.eos_id ?? payload.steam_id64;
  const cooldownKey = `banname:cooldown:${identity}:${match.ruleId}`;
  if (!(await claimEnforcementCooldown(redis, cooldownKey))) {
    return { outcome: 'cooldown', ruleId: match.ruleId };
  }

  const playerId = await resolveOrCreatePlayer(db, {
    eosId: payload.eos_id,
    steamId64: payload.steam_id64,
    name: payload.name,
  });

  // A kick past the escalation threshold is downgraded to an alert.
  const kicksKey = `banname:kicks:${identity}`;
  const escalated = match.action === 'kick' && (await countKickAndCheckEscalation(redis, kicksKey));
  const effectiveAction: BannedNameAction = escalated ? 'alert' : match.action;

  const kick =
    effectiveAction === 'kick'
      ? await enqueueKick(redis, serverId, identity, buildBannedNameKickMessage(match.reason))
      : null;
  const kickEnqueued = kick?.enqueued ?? false;
  // A kick that never ran must not hold the cooldown or count towards escalation: the next
  // connect has to retry it as a kick.
  if (kick && !kick.enqueued) {
    await redis.del(cooldownKey);
    await releaseKickCount(redis, kicksKey);
  }

  if (playerId) {
    await db.insert(moderationActions).values({
      playerId,
      serverId,
      actionType: 'name_kick',
      authorSystemLabel: 'banname-worker',
      reason: match.reason,
      context: {
        rule_id: match.ruleId,
        nickname: payload.name,
        match_type: match.matchType,
        action: effectiveAction,
        escalated,
        kick_enqueued: kickEnqueued,
        kick_outcome: kick?.outcome ?? null,
      },
    });
  }

  await db
    .update(bannedNameRules)
    .set({ hitCount: sql`${bannedNameRules.hitCount} + 1`, lastHitAt: new Date() })
    .where(eq(bannedNameRules.id, match.ruleId));

  const matchedEvent: EventEnvelope = {
    event_id: uuidv7(),
    version: 1,
    type: 'banname.matched',
    server_id: serverId,
    ts: new Date().toISOString(),
    actor: { kind: 'system', id: null },
    correlation_id: null,
    payload: {
      player_id: playerId,
      rule_id: match.ruleId,
      nickname: payload.name,
      action: effectiveAction,
      escalated,
    },
  };
  await announceEnforcementEvent(db, redis, matchedEvent, {
    playerId,
    ruleId: match.ruleId,
    nickname: payload.name,
    action: effectiveAction,
    escalated,
    serverId,
  });

  return {
    outcome: 'handled',
    playerId,
    ruleId: match.ruleId,
    matchType: match.matchType,
    ruleAction: match.action,
    effectiveAction,
    escalated,
    kickEnqueued,
  };
}
