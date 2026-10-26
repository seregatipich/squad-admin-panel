import { bannedIpRules, type DatabaseClient, moderationActions, players } from '@squad/db';
import { buildBannedIpKickMessage } from '@squad/shared-config/banned-ips';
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
import type { BannedIpRuleCache } from './rules-cache.js';

interface BannedIpEventPayload {
  steam_id64: string;
  eos_id: string | null;
  name: string;
  ip?: string | null;
}

export type BannedIpConnectOutcome =
  | { outcome: 'ignored' }
  | { outcome: 'no_match' }
  | { outcome: 'cooldown'; ruleId: string }
  | { outcome: 'handled'; ruleId: string; kickEnqueued: boolean; escalated: boolean };

/**
 * BANIP-1 enforcement for `player.connected`: matches the connect payload's
 * `ip` against cached active `banned_ip_rules` and, on a hit, kicks via
 * worker-rcon, records an `ip_kick` ledger row, bumps the rule counters, and
 * emits a `banip.matched` event plus live-bus frame. Mirrored on
 * {@link handleBannedNameEvent}; IP rules never alert — kick is the only
 * action, since the rule exists solely to keep the address off the server.
 *
 * Escalation mirrors banname: after 3 kicks inside 10 minutes the loop stops
 * sending kicks (they cost an RCON slot each) but keeps counting hits — the
 * player still can't play because every reconnect re-parses and re-matches.
 */
async function resolvePlayerId(
  db: DatabaseClient,
  payload: BannedIpEventPayload,
): Promise<string | null> {
  const filters: SQL[] = [];
  if (payload.eos_id) filters.push(eq(players.eosId, payload.eos_id));
  if (payload.steam_id64) filters.push(eq(players.steamId64, BigInt(payload.steam_id64)));
  if (filters.length === 0) return null;
  const rows = await db
    .select({ id: players.id })
    .from(players)
    .where(filters.length === 1 ? filters[0] : or(...filters))
    .limit(1);
  return rows[0]?.id ?? null;
}

export async function handleBannedIpConnect(
  db: DatabaseClient,
  redis: Redis,
  { serverId, event }: { serverId: string; event: EventEnvelope },
  cache: BannedIpRuleCache,
): Promise<BannedIpConnectOutcome> {
  if (event.type !== 'player.connected') return { outcome: 'ignored' };
  const payload = event.payload as BannedIpEventPayload;
  const ip = payload.ip;
  if (!ip) return { outcome: 'no_match' };

  const match = await cache.match(ip);
  if (!match) return { outcome: 'no_match' };

  const identity = payload.eos_id ?? payload.steam_id64;
  const cooldownKey = `banip:cooldown:${identity}:${match.id}`;
  if (!(await claimEnforcementCooldown(redis, cooldownKey))) {
    return { outcome: 'cooldown', ruleId: match.id };
  }

  const kicksKey = `banip:kicks:${identity}`;
  const escalated = await countKickAndCheckEscalation(redis, kicksKey);
  const kick =
    !escalated && identity
      ? await enqueueKick(redis, serverId, identity, buildBannedIpKickMessage(match.reason))
      : null;
  const kickEnqueued = kick?.enqueued ?? false;
  // A kick that never ran must not hold the cooldown or count towards escalation: the next
  // connect has to retry it as a kick.
  if (kick && !kick.enqueued) {
    await redis.del(cooldownKey);
    await releaseKickCount(redis, kicksKey);
  }

  // Ledger row: the kick record lives in moderation_actions so the player
  // card's history shows why the join was refused. The connect-time identity
  // upsert ran before this handler (index.ts awaits handlePlayerConnected
  // first), so a row exists for any connector with a resolvable identity.
  const playerId = await resolvePlayerId(db, payload);
  if (playerId) {
    await db.insert(moderationActions).values({
      playerId,
      serverId,
      actionType: 'ip_kick',
      authorSystemLabel: 'banip-worker',
      reason: match.reason,
      context: {
        rule_id: match.id,
        pattern: match.pattern,
        ip,
        kick_enqueued: kickEnqueued,
        kick_outcome: kick?.outcome ?? null,
        escalated,
      },
    });
  }

  await db
    .update(bannedIpRules)
    .set({ hitCount: sql`${bannedIpRules.hitCount} + 1`, lastHitAt: new Date() })
    .where(eq(bannedIpRules.id, match.id));

  const matchedEvent: EventEnvelope = {
    event_id: uuidv7(),
    version: 1,
    type: 'banip.matched',
    server_id: serverId,
    ts: new Date().toISOString(),
    actor: { kind: 'system', id: null },
    correlation_id: null,
    payload: {
      player_id: playerId,
      rule_id: match.id,
      ip,
      kick_enqueued: kickEnqueued,
    },
  };
  await announceEnforcementEvent(db, redis, matchedEvent, {
    playerId,
    ruleId: match.id,
    ip,
    kickEnqueued,
    escalated,
    serverId,
  });

  return { outcome: 'handled', ruleId: match.id, kickEnqueued, escalated };
}
