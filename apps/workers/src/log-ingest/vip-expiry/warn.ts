import { type DatabaseClient, expiryNotifications, players, roleExpirySettings } from '@squad/db';
import {
  type EventEnvelope,
  isRconDispatchUndelivered,
  type PlayerConnectedPayload,
} from '@squad/shared-types';
import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import { type RconEnqueue, sendRconCommand } from '../chat/commands.js';

export type VipExpiryWarnOutcome =
  | { outcome: 'ignored' }
  | { outcome: 'player_not_found' }
  | { outcome: 'no_pending' }
  | { outcome: 'warn_disabled'; stamped: number }
  | { outcome: 'warned'; windowDays: number; stamped: number };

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

async function isWarnInGameEnabled(db: DatabaseClient): Promise<boolean> {
  const rows = await db
    .select({ enabled: roleExpirySettings.warnInGame })
    .from(roleExpirySettings)
    .where(eq(roleExpirySettings.id, 1))
    .limit(1);
  return rows[0]?.enabled ?? true;
}

/**
 * VIPSUB-4 (#170): delivers the one-shot in-game VIP expiry warning. On
 * `player.connected`, any pending `expiry_notifications` rows for the player
 * (recipient `player`, `queued_at IS NULL`) produce a single `AdminWarn`
 * — «VIP истекает через N дн.» with the most urgent (smallest) pending window
 * — and every pending row is stamped `queued_at` so the next connect does not
 * re-warn. With `role_expiry_settings.warn_in_game=false` nothing is sent, but the rows
 * are still stamped to avoid an infinite pending queue.
 *
 * The rows are stamped first, atomically (`UPDATE … RETURNING`), and sent
 * after: concurrent connects of one player cannot both warn. When sending
 * fails, or worker-rcon drops the warn before the game or the game rejects it
 * (the result is read, see `sendRconCommand`), the stamp is undone so the next
 * connect retries.
 */
export async function handleVipExpiryWarnConnect(
  db: DatabaseClient,
  redis: RconEnqueue,
  { serverId, event }: { serverId: string; event: EventEnvelope },
): Promise<VipExpiryWarnOutcome> {
  if (event.type !== 'player.connected') return { outcome: 'ignored' };
  const payload = event.payload as PlayerConnectedPayload;
  const playerId = await findConnectingPlayerId(db, payload);
  if (!playerId) return { outcome: 'player_not_found' };

  // Claimed in one statement, so two connects racing for the same pending rows
  // cannot both read them as unsent: only the UPDATE that stamps a row gets it.
  const claimed = await db
    .update(expiryNotifications)
    .set({ queuedAt: new Date() })
    .where(
      and(
        eq(expiryNotifications.playerId, playerId),
        eq(expiryNotifications.recipient, 'player'),
        isNull(expiryNotifications.queuedAt),
      ),
    )
    .returning({ id: expiryNotifications.id, windowDays: expiryNotifications.windowDays });
  if (claimed.length === 0) return { outcome: 'no_pending' };

  const windowDays = Math.min(...claimed.map((row) => row.windowDays));
  let enabled: boolean;
  try {
    enabled = await isWarnInGameEnabled(db);
    if (enabled) {
      const dispatched = await sendRconCommand(redis, {
        serverId,
        command: 'AdminWarn',
        args: [payload.eos_id ?? payload.steam_id64, `VIP истекает через ${windowDays} дн.`],
        source: 'worker:log-ingest:vip-expiry-warn',
      });
      if (isRconDispatchUndelivered(dispatched)) {
        throw new Error(`vip expiry warn was not delivered to the game: ${dispatched}`);
      }
    }
  } catch (err) {
    // Nothing was sent: give the rows back so the next connect warns.
    await db
      .update(expiryNotifications)
      .set({ queuedAt: null })
      .where(
        inArray(
          expiryNotifications.id,
          claimed.map((row) => row.id),
        ),
      )
      .catch(() => undefined);
    throw err;
  }

  return enabled
    ? { outcome: 'warned', windowDays, stamped: claimed.length }
    : { outcome: 'warn_disabled', stamped: claimed.length };
}
