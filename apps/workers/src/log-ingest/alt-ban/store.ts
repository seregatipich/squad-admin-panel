import {
  type DatabaseClient,
  findConfirmedAltLinks,
  moderationActions,
  players,
  raiseAltBanAlert,
} from '@squad/db';
import { isBanInForce } from '@squad/shared-config';
import {
  type AltBanEvasionSuspectedPayload,
  type EventEnvelope,
  type PlayerConnectedPayload,
  validatePayload,
} from '@squad/shared-types';
import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import type Redis from 'ioredis';
import { v7 as uuidv7 } from 'uuid';
import { persistEventEnvelope } from '../event-store.js';
import { publish } from '../publish.js';

/** Minimum gap between two evasion signals raised for one connecting player. */
const ALT_BAN_EVASION_COOLDOWN_SECONDS = 600;

export type AltBanConnectOutcome =
  | { outcome: 'ignored' }
  | { outcome: 'player_not_found' }
  | { outcome: 'no_confirmed_alt'; connectingPlayerId: string }
  | { outcome: 'no_active_ban'; connectingPlayerId: string }
  | { outcome: 'cooldown'; connectingPlayerId: string }
  | {
      outcome: 'detected';
      connectingPlayerId: string;
      bannedPlayerIds: string[];
      alertsRaised: number;
      signalEventId: string;
    };

async function findConnectingPlayerId(
  db: DatabaseClient,
  payload: PlayerConnectedPayload,
): Promise<string | null> {
  const steamIdentity = eq(players.steamId64, BigInt(payload.steam_id64));
  const identity = payload.eos_id
    ? or(steamIdentity, eq(players.eosId, payload.eos_id))
    : steamIdentity;
  const rows = await db.select({ id: players.id }).from(players).where(identity).limit(1);
  return rows[0]?.id ?? null;
}

/**
 * Detects a confirmed alt joining while a linked account has an unreverted,
 * unexpired local ban, persists the ALT-7 domain event, and raises configured
 * AUTO-3 alerts through the shared emitter. A player reconnecting within
 * {@link ALT_BAN_EVASION_COOLDOWN_SECONDS} of the last signal is not signalled
 * again (`SET NX EX` on `altban:cooldown:<player>`).
 */
export async function handleAltBanConnect(
  db: DatabaseClient,
  redis: Redis,
  event: EventEnvelope,
): Promise<AltBanConnectOutcome> {
  if (event.type !== 'player.connected') return { outcome: 'ignored' };
  const validated = validatePayload(event.type, event.payload);
  if (!validated.ok) return { outcome: 'ignored' };
  const payload = validated.data;
  const connectingPlayerId = await findConnectingPlayerId(db, payload);
  if (!connectingPlayerId) return { outcome: 'player_not_found' };

  const confirmedLinks = await findConfirmedAltLinks(db, connectingPlayerId);
  if (confirmedLinks.length === 0) {
    return { outcome: 'no_confirmed_alt', connectingPlayerId };
  }

  const linkedPlayerIds = confirmedLinks.map((link) => link.linkedPlayerId);
  const banRows = await db
    .select({
      playerId: moderationActions.playerId,
      context: moderationActions.context,
      createdAt: moderationActions.createdAt,
    })
    .from(moderationActions)
    .where(
      and(
        inArray(moderationActions.playerId, linkedPlayerIds),
        eq(moderationActions.actionType, 'ban'),
        isNull(moderationActions.revertedAt),
      ),
    );
  // A temporary ban is never reverted when it runs out, so its expiry has to be checked here.
  const now = Date.now();
  const activeBans = banRows.filter((ban) =>
    isBanInForce((ban.context ?? {}) as Record<string, unknown>, ban.createdAt, now),
  );
  const bannedPlayerIds = Array.from(new Set(activeBans.map((ban) => ban.playerId)));
  if (bannedPlayerIds.length === 0) {
    return { outcome: 'no_active_ban', connectingPlayerId };
  }

  const cooldownKey = `altban:cooldown:${connectingPlayerId}`;
  const claimed = await redis.set(cooldownKey, '1', 'EX', ALT_BAN_EVASION_COOLDOWN_SECONDS, 'NX');
  if (!claimed) return { outcome: 'cooldown', connectingPlayerId };

  try {
    return await raiseEvasionSignal(db, redis, event, {
      connectingPlayerId,
      bannedPlayerIds,
    });
  } catch (err) {
    // The signal did not go out; keeping the cooldown would silence the next
    // reconnects for its whole window.
    await redis.del(cooldownKey).catch(() => undefined);
    throw err;
  }
}

/**
 * Persists and publishes the ALT-7 domain event for one evasion and raises its
 * configured alerts. The caller holds the evasion cooldown.
 */
async function raiseEvasionSignal(
  db: DatabaseClient,
  redis: Redis,
  event: EventEnvelope,
  {
    connectingPlayerId,
    bannedPlayerIds,
  }: { connectingPlayerId: string; bannedPlayerIds: string[] },
): Promise<AltBanConnectOutcome> {
  const signalEventId = uuidv7();
  const signalPayload: AltBanEvasionSuspectedPayload = {
    target_player_id: connectingPlayerId,
    confirmed_alt_ids: bannedPlayerIds,
    candidate_ids: [],
    trigger: 'player_connected',
    server_id: event.server_id,
    connection_event_id: event.event_id,
  };
  const signalEvent: EventEnvelope = {
    event_id: signalEventId,
    version: 1,
    type: 'alt.ban_evasion_suspected',
    server_id: event.server_id,
    ts: event.ts,
    actor: { kind: 'system', id: null },
    correlation_id: event.event_id,
    payload: signalPayload,
  };
  await persistEventEnvelope(db, signalEvent);
  await publish(redis, signalEvent);
  const alertsRaised = await raiseAltBanAlert(db, redis, signalPayload);

  return {
    outcome: 'detected',
    connectingPlayerId,
    bannedPlayerIds,
    alertsRaised,
    signalEventId,
  };
}
