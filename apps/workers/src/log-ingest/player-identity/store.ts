import {
  appendAuditEntry,
  type DatabaseClient,
  enqueueAdminsCfgSyncForLinkedPlayer,
  type GeoLookup,
  playerNameHistory,
  players,
  recordIpObservation,
  resolveGeo,
} from '@squad/db';
import { normalizePlayerName } from '@squad/shared-config';
import type { EventEnvelope, PlayerConnectedPayload } from '@squad/shared-types';
import { eq, sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';

/** System label attributed to audit rows written by this worker. */
const SYSTEM_LABEL = 'log-ingest';

/** The canonical-identity row this handler needs to resolve a connect event. */
interface IdentityRow {
  id: string;
  steamId64: bigint | null;
  canonicalName: string;
  eosId: string | null;
  steamEosConflict: boolean;
  lastSeenAt: Date;
}

export type PlayerConnectedOutcome =
  | { outcome: 'ignored' }
  | { outcome: 'created'; playerId: string }
  | {
      outcome: 'updated';
      playerId: string;
      nameChanged: boolean;
      steamLinked: boolean;
      conflict: boolean;
    };

async function writeSystemAudit(
  db: Pick<DatabaseClient, 'insert'>,
  action: string,
  targetId: string,
  context: Record<string, unknown>,
): Promise<void> {
  await appendAuditEntry(db, {
    actor: { kind: 'system', label: SYSTEM_LABEL },
    actionType: action,
    targetType: 'player',
    targetId,
    context,
  });
}

/**
 * Resolves the canonical identity row for a connect event, keyed on `eos_id`
 * (§1.1.2). When a `steam_id64` is present the lookup also matches by steam so
 * an eos-less row created elsewhere (e.g. an RCON poll) can be back-filled
 * rather than duplicated; the eos match still takes precedence for a row that
 * carries both.
 */
const IDENTITY_ROW_COLUMNS = {
  id: players.id,
  steamId64: players.steamId64,
  canonicalName: players.canonicalName,
  eosId: players.eosId,
  steamEosConflict: players.steamEosConflict,
  lastSeenAt: players.lastSeenAt,
} as const;

async function lookupIdentity(
  db: DatabaseClient,
  eosId: string | null,
  steamId64: bigint | null,
): Promise<IdentityRow | null> {
  // Queried as two deterministic lookups, not a single `or(...)` with an
  // unordered `.limit(1)`: with both an eos_id and a steam_id64 present, a
  // combined OR query can match two distinct rows (one carrying only the
  // eos_id, another only the steam_id64) and which one comes back is
  // undefined — silently violating the documented eos-first precedence and
  // risking a unique-constraint throw in applyToExisting instead of the
  // eos_steam_conflict audit path (#63 finding 932).
  if (eosId) {
    const byEos = await db
      .select(IDENTITY_ROW_COLUMNS)
      .from(players)
      .where(eq(players.eosId, eosId))
      .limit(1);
    if (byEos[0]) return byEos[0];
  }
  if (steamId64 !== null) {
    const bySteam = await db
      .select(IDENTITY_ROW_COLUMNS)
      .from(players)
      .where(eq(players.steamId64, steamId64))
      .limit(1);
    if (bySteam[0]) return bySteam[0];
  }
  return null;
}

/**
 * The moment a connect event happened, for ordering it against stored state:
 * the envelope's timestamp, capped at the current time so a log host whose
 * clock runs ahead cannot push `last_seen_at` into the future. An unparsable
 * timestamp falls back to the current time.
 */
function eventTime(event: EventEnvelope): Date {
  const now = Date.now();
  const at = Date.parse(event.ts);
  return new Date(Number.isNaN(at) ? now : Math.min(at, now));
}

/**
 * Applies a connect event to the identity row it resolved to.
 *
 * Replay safety: the log tail re-reads its last lines after a restart or a
 * reconnect, so the same (or an older) connect can arrive after newer state was
 * stored. An event that is not newer than the stored `last_seen_at` is a replay
 * and may only back-fill identifiers the row still lacks (an unset `eos_id` or
 * `steam_id64`), which never moves data backwards: it leaves `last_seen_at`
 * alone, does not roll `canonical_name` back, does not overwrite a stored steam
 * id, flags no conflict and writes no name history. The first processing of an
 * event is newer than what the row held before it, so it is never mistaken for
 * a replay. worker-rcon's poll also stamps `last_seen_at`, with its own clock;
 * when that lands between a connect and its processing the connect is treated
 * as a replay, which only defers its name and conflict update to the next
 * connect or poll.
 */
async function applyToExisting(
  db: DatabaseClient,
  row: IdentityRow,
  payload: PlayerConnectedPayload,
  steamId64: bigint | null,
  geoLookup: GeoLookup | null,
  eventAt: Date,
): Promise<PlayerConnectedOutcome> {
  const isReplay = eventAt <= row.lastSeenAt;
  const updates: Record<string, unknown> = isReplay
    ? {}
    : {
        lastSeenAt: sql`GREATEST(${players.lastSeenAt}, ${eventAt.toISOString()}::timestamptz)`,
        updatedAt: new Date(),
      };

  if (!row.eosId && payload.eos_id) {
    updates.eosId = payload.eos_id;
  }

  let steamLinked = false;
  let conflict = false;
  if (steamId64 !== null && row.steamId64 !== steamId64) {
    // The steam_id64 to (back)fill might already belong to a *different*
    // row than the one lookupIdentity resolved by eos_id — e.g. an earlier
    // RCON poll created a steam-only row before this player's eos-only row
    // ever linked a steam id. Setting it here regardless would violate
    // players_steam_id64_unique_idx; treat it the same as a same-row
    // conflict instead of crashing before the audit runs (#63 finding 932).
    const ownedByOther = (
      await db
        .select({ id: players.id })
        .from(players)
        .where(eq(players.steamId64, steamId64))
        .limit(1)
    )[0]?.id;
    if (ownedByOther && ownedByOther !== row.id) {
      if (!isReplay) {
        if (!row.steamEosConflict) updates.steamEosConflict = true;
        conflict = true;
      }
    } else if (row.steamId64 === null) {
      updates.steamId64 = steamId64;
      steamLinked = true;
    } else if (!isReplay) {
      // A known eos_id arriving with a different steam_id64: flag the identity,
      // store the last observed steam, and raise an audit-alert (§1.1.2).
      updates.steamId64 = steamId64;
      if (!row.steamEosConflict) updates.steamEosConflict = true;
      conflict = true;
    }
  }

  const nameChanged = !isReplay && row.canonicalName !== payload.name;
  if (nameChanged) {
    updates.canonicalName = payload.name;
    updates.canonicalNameNormalized = normalizePlayerName(payload.name);
  }

  // Player update, name history and audit rows commit together so an audit
  // failure cannot leave a steam link or conflict flag without its audit row.
  await db.transaction(async (tx) => {
    if (Object.keys(updates).length > 0) {
      await tx.update(players).set(updates).where(eq(players.id, row.id));
    }

    if (updates.eosId) {
      await enqueueAdminsCfgSyncForLinkedPlayer(tx, row.id, {
        reason: 'player.eos_linked',
        actor_player_id: null,
        enqueued_at: eventAt.toISOString(),
        request_id: `player-eos-link:${row.id}`,
      });
    }

    if (nameChanged) {
      const normalized = normalizePlayerName(payload.name);
      await tx
        .insert(playerNameHistory)
        .values({
          playerId: row.id,
          name: payload.name,
          nameNormalized: normalized,
          firstSeenAt: eventAt,
          lastSeenAt: eventAt,
        })
        .onConflictDoUpdate({
          target: [playerNameHistory.playerId, playerNameHistory.nameNormalized],
          set: {
            lastSeenAt: sql`GREATEST(${playerNameHistory.lastSeenAt}, ${eventAt.toISOString()}::timestamptz)`,
            observationCount: sql`${playerNameHistory.observationCount} + 1`,
          },
        });
    }

    if (steamLinked) {
      await writeSystemAudit(tx, 'player.steam_linked', row.id, {
        steam_id64: payload.steam_id64,
        eos_id: payload.eos_id,
      });
    }

    if (conflict) {
      await writeSystemAudit(tx, 'player.eos_steam_conflict', row.id, {
        eos_id: payload.eos_id,
        stored_steam_id64: row.steamId64?.toString() ?? null,
        observed_steam_id64: payload.steam_id64,
      });
    }
  });

  if (payload.ip) {
    await recordIpObservation(db, {
      playerId: row.id,
      ip: payload.ip,
      geo: resolveGeo(geoLookup, payload.ip),
      observedAt: eventAt,
    });
  }

  return { outcome: 'updated', playerId: row.id, nameChanged, steamLinked, conflict };
}

/**
 * Upserts the canonical player identity for one `player.connected` event,
 * keyed on `eos_id`, implementing the connection-handling algorithm of
 * §1.1.2 (PLAYER-1, #22). The operation is idempotent and replay-safe: an event
 * not newer than the stored `last_seen_at` (a replayed log line) changes
 * nothing but back-fills of missing identifiers, see {@link applyToExisting}; and
 * concurrent connects of the same player collapse onto a single row via the
 * partial-unique `players_eos_id_unique_idx`.
 *
 * Session creation is out of scope (PRES-1/#48); this only maintains identity.
 *
 * @param geoLookup - GeoLite2 reader used to resolve the connect IP's country
 *   and city for `player_ip_history`; `null` (no database configured) records
 *   the IP with NULL geo fields.
 */
export async function handlePlayerConnected(
  db: DatabaseClient,
  event: EventEnvelope,
  geoLookup: GeoLookup | null = null,
): Promise<PlayerConnectedOutcome> {
  if (event.type !== 'player.connected') return { outcome: 'ignored' };
  const payload = event.payload as PlayerConnectedPayload;
  const steamId64 = payload.steam_id64 ? BigInt(payload.steam_id64) : null;
  if (!payload.eos_id && steamId64 === null) return { outcome: 'ignored' };
  const eventAt = eventTime(event);

  const existing = await lookupIdentity(db, payload.eos_id, steamId64);
  if (existing) {
    return applyToExisting(db, existing, payload, steamId64, geoLookup, eventAt);
  }

  const playerId = uuidv7();
  const normalized = normalizePlayerName(payload.name);
  const created = await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(players)
      .values({
        id: playerId,
        steamId64,
        eosId: payload.eos_id,
        canonicalName: payload.name,
        canonicalNameNormalized: normalized,
        firstSeenAt: eventAt,
        lastSeenAt: eventAt,
      })
      .onConflictDoNothing()
      .returning({ id: players.id });
    if (inserted.length === 0) return false;

    await tx
      .insert(playerNameHistory)
      .values({ playerId, name: payload.name, nameNormalized: normalized })
      .onConflictDoNothing();

    await writeSystemAudit(tx, 'player.created', playerId, {
      steam_id64: payload.steam_id64,
      eos_id: payload.eos_id,
      canonical_name: payload.name,
    });
    return true;
  });

  if (!created) {
    // A concurrent connect created the row first; fold onto it instead of
    // duplicating. If it still cannot be found the conflict was on a
    // constraint we do not own, so there is nothing safe to do.
    const raced = await lookupIdentity(db, payload.eos_id, steamId64);
    if (!raced) return { outcome: 'ignored' };
    return applyToExisting(db, raced, payload, steamId64, geoLookup, eventAt);
  }

  if (payload.ip) {
    await recordIpObservation(db, {
      playerId,
      ip: payload.ip,
      geo: resolveGeo(geoLookup, payload.ip),
      observedAt: eventAt,
    });
  }

  return { outcome: 'created', playerId };
}
