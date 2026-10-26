import {
  appendAuditEntry,
  type ClosedReason,
  type DatabaseClient,
  enqueueAdminsCfgSyncForLinkedPlayer,
  playerKitTime,
  playerNameHistory,
  playerSessions,
  players,
  type SessionMode,
  serverQueueDaily,
} from '@squad/db';
import { normalizePlayerName, normalizeRoleName } from '@squad/shared-config';
import { and, eq, inArray, isNull, notInArray, or, sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import type { RconPlayer } from './parse-list-players.js';

/** Default `ListPlayers` poll cadence (ms); mirrors `SupervisorOptions.pollIntervalMs` in supervisor.ts. */
const DEFAULT_POLL_INTERVAL_MS = 30_000;

async function writeSystemAudit(
  db: DatabaseClient,
  action: string,
  targetId: string,
  context: Record<string, unknown>,
): Promise<void> {
  await appendAuditEntry(db, {
    actor: { kind: 'system', label: 'rcon-sync' },
    actionType: action,
    targetType: 'player',
    targetId,
    context,
  });
}

interface IdentityRow {
  id: string;
  steamId64: bigint | null;
  eosId: string | null;
  steamEosConflict: boolean;
}

/**
 * Reports a player whose upsert failed; the rest of the poll still proceeds.
 * @param player - The `ListPlayers` entry whose transaction rolled back.
 * @param error - The error that aborted it.
 */
export type UpsertPlayerErrorHandler = (player: RconPlayer, error: Error) => void;

/**
 * How long a player who is still online may go without `players.last_seen_at`
 * (and the current name's `player_name_history.last_seen_at`) being rewritten.
 * Both columns are indexed, so every write is a new heap tuple plus index
 * entries on a 10-index table, and stamping every online player every 30 s
 * was ~800 such writes per poll round at 5 servers x 80 players. Readers show
 * a "last seen" date or order lists by it, so a few minutes of lag for a
 * player who is online right now is invisible; a player who leaves is stamped
 * by the log-ingest disconnect handler regardless.
 */
export const PLAYER_LAST_SEEN_REFRESH_MS = 5 * 60_000;

/** A player already in `players`, as {@link lookupKnownPlayers} read it. */
interface KnownPlayerRow extends IdentityRow {
  canonicalName: string;
  lastSeenAt: Date;
}

/** An existing player whose name changed or whose `last_seen_at` went stale. */
interface PlayerRefresh {
  playerId: string;
  player: RconPlayer;
  nameChanged: boolean;
}

/**
 * Upserts the canonical identity of every player in one `ListPlayers` poll
 * and returns the resolved `players.id` per `eos_id`, so the kit-time and
 * session steps of the same poll need no identity lookup of their own.
 *
 * The roster is read with one query. A player who is already known, whose
 * identity needs no repair and whose name is unchanged is left alone until
 * {@link PLAYER_LAST_SEEN_REFRESH_MS} has passed; the others (a changed name,
 * or a stale `last_seen_at`) are written together: one `UPDATE ... FROM
 * (VALUES ...)` on `players` and up to two multi-row upserts on
 * `player_name_history`, in one transaction. `observation_count` grows only
 * when the name changes (or returns to an earlier one), not on every poll.
 *
 * New players, and players whose identity needs repair (a missing
 * `eos_id`/`steam_id64` link, or a split identity), run one by one, each in
 * its own transaction, so one bad row never aborts the poll: a failure is
 * rolled back, passed to `onPlayerError`, and the loop continues. The same
 * per-player path takes over if the batched write fails. The audit row is
 * written in the same transaction, after the UPDATE it describes, so a
 * rolled-back link never leaves a false entry in the append-only `audit_log`.
 *
 * A split identity — one row holding the `eos_id` and a different row
 * holding the `steam_id64` (#967) — cannot be merged here without violating
 * the unique indexes, so the eos row is updated without the steam link and
 * flagged `steam_eos_conflict`; the `player.eos_steam_conflict` audit is
 * written only when that flag is first raised.
 *
 * @param db - Database client.
 * @param incoming - Players parsed from the current `ListPlayers` response.
 * @param onPlayerError - Called for each player whose upsert failed.
 * @param now - Instant of the poll; the timestamp written for refreshed players.
 * @returns `players.id` by `eos_id` for every player the poll resolved; a
 *   player whose upsert failed is absent.
 */
export async function upsertPlayers(
  db: DatabaseClient,
  incoming: RconPlayer[],
  onPlayerError?: UpsertPlayerErrorHandler,
  now: Date = new Date(),
): Promise<Map<string, string>> {
  const idsByEos = new Map<string, string>();
  // A player listed twice must be written once: a multi-row upsert cannot
  // touch the same target row twice.
  const roster = [...new Map(incoming.map((p) => [p.eos_id, p])).values()];
  if (roster.length === 0) return idsByEos;

  let known: KnownPlayers;
  try {
    known = await lookupKnownPlayers(db, roster);
  } catch (err) {
    for (const p of roster) onPlayerError?.(p, err as Error);
    return idsByEos;
  }

  const refreshes: PlayerRefresh[] = [];
  const oneByOne: RconPlayer[] = [];
  const refreshedPlayerIds = new Set<string>();
  for (const p of roster) {
    const match = known.match(p);
    if (!match || needsIdentityWrite(match.row, match.steamHeldElsewhere, p)) {
      oneByOne.push(p);
      continue;
    }
    const playerId = match.row.id;
    idsByEos.set(p.eos_id, playerId);
    // Two roster entries can resolve to one row (an eos entry and a steam one).
    if (refreshedPlayerIds.has(playerId)) continue;
    const nameChanged = match.row.canonicalName !== p.name;
    const stale = now.getTime() - match.row.lastSeenAt.getTime() >= PLAYER_LAST_SEEN_REFRESH_MS;
    if (!nameChanged && !stale) continue;
    refreshedPlayerIds.add(playerId);
    refreshes.push({ playerId, player: p, nameChanged });
  }

  if (refreshes.length > 0) {
    try {
      await db.transaction((tx) => refreshPlayers(tx as unknown as DatabaseClient, refreshes, now));
    } catch {
      // Find the offending player instead of failing the whole batch.
      oneByOne.push(...refreshes.map((refresh) => refresh.player));
    }
  }

  for (const p of oneByOne) {
    try {
      // The transaction exposes the same query builder as the client.
      const playerId = await db.transaction((tx) =>
        upsertPlayer(tx as unknown as DatabaseClient, p),
      );
      idsByEos.set(p.eos_id, playerId);
    } catch (err) {
      idsByEos.delete(p.eos_id);
      onPlayerError?.(p, err as Error);
    }
  }
  return idsByEos;
}

/** Whether {@link upsertPlayer} would have to change identity columns, not just the name and timestamps. */
function needsIdentityWrite(row: IdentityRow, steamHeldElsewhere: boolean, p: RconPlayer): boolean {
  const missingEos = !row.eosId && Boolean(p.eos_id);
  const linksSteam = !row.steamId64 && Boolean(p.steam_id64) && !steamHeldElsewhere;
  const raisesConflict = steamHeldElsewhere && !row.steamEosConflict;
  return missingEos || linksSteam || raisesConflict;
}

/**
 * Writes the name and freshness of already-known players in a fixed number of
 * statements, whatever the roster size: one `UPDATE ... FROM (VALUES ...)` on
 * `players` and up to two multi-row upserts on `player_name_history` (one for
 * changed names, which count an observation; one for a plain `last_seen_at`
 * refresh, which does not). `refreshes` holds each player id at most once.
 */
async function refreshPlayers(
  db: DatabaseClient,
  refreshes: PlayerRefresh[],
  now: Date,
): Promise<void> {
  const stamp = sql`${now.toISOString()}::timestamptz`;
  const values = refreshes.map(({ playerId, player }) => ({
    playerId,
    name: player.name,
    nameNormalized: normalizePlayerName(player.name),
  }));
  await db.execute(sql`
    UPDATE players SET
      last_seen_at = ${stamp},
      updated_at = ${stamp},
      canonical_name = v.name,
      canonical_name_normalized = v.name_normalized
    FROM (VALUES ${sql.join(
      values.map((row) => sql`(${row.playerId}::uuid, ${row.name}, ${row.nameNormalized})`),
      sql`, `,
    )}) AS v(id, name, name_normalized)
    WHERE players.id = v.id`);

  const historyRows = (nameChanged: boolean) =>
    values.filter((_, index) => refreshes[index]?.nameChanged === nameChanged);
  const changedNames = historyRows(true);
  if (changedNames.length > 0) {
    await db
      .insert(playerNameHistory)
      .values(changedNames)
      .onConflictDoUpdate({
        target: [playerNameHistory.playerId, playerNameHistory.nameNormalized],
        set: {
          lastSeenAt: now,
          observationCount: sql`${playerNameHistory.observationCount} + 1`,
        },
      });
  }
  const unchangedNames = historyRows(false);
  if (unchangedNames.length > 0) {
    await db
      .insert(playerNameHistory)
      .values(unchangedNames)
      .onConflictDoUpdate({
        target: [playerNameHistory.playerId, playerNameHistory.nameNormalized],
        set: { lastSeenAt: now },
      });
  }
}

/** The `players` rows a roster maps onto, searchable per roster entry. */
interface KnownPlayers {
  /** The row for `p` (eos match preferred), and whether a different row holds its steam id. */
  match(p: RconPlayer): { row: KnownPlayerRow; steamHeldElsewhere: boolean } | null;
}

/** Reads every `players` row matching the roster's `eos_id`s or `steam_id64`s in one query. */
async function lookupKnownPlayers(db: DatabaseClient, roster: RconPlayer[]): Promise<KnownPlayers> {
  const eosIds = roster.map((p) => p.eos_id);
  const steamIds = roster.flatMap((p) => (p.steam_id64 ? [BigInt(p.steam_id64)] : []));
  const rows = await db
    .select({
      id: players.id,
      steamId64: players.steamId64,
      eosId: players.eosId,
      steamEosConflict: players.steamEosConflict,
      canonicalName: players.canonicalName,
      lastSeenAt: players.lastSeenAt,
    })
    .from(players)
    .where(
      steamIds.length === 0
        ? inArray(players.eosId, eosIds)
        : or(inArray(players.eosId, eosIds), inArray(players.steamId64, steamIds)),
    );
  const byEos = new Map<string, KnownPlayerRow>();
  const bySteam = new Map<bigint, KnownPlayerRow>();
  for (const row of rows) {
    if (row.eosId) byEos.set(row.eosId, row);
    if (row.steamId64 !== null) bySteam.set(row.steamId64, row);
  }
  return {
    match(p) {
      const steamRow = p.steam_id64 ? bySteam.get(BigInt(p.steam_id64)) : undefined;
      const row = byEos.get(p.eos_id) ?? steamRow;
      if (!row) return null;
      return { row, steamHeldElsewhere: steamRow !== undefined && steamRow.id !== row.id };
    },
  };
}

/**
 * Loads the rows matching `p` by eos or steam and prefers the eos match. The
 * partial-unique eos and steam indexes bound the result to two rows.
 */
async function lookupIdentity(
  db: DatabaseClient,
  p: RconPlayer,
  steamBigint: bigint | null,
): Promise<{ row: IdentityRow; steamHeldElsewhere: boolean } | null> {
  const matchClause =
    steamBigint === null
      ? eq(players.eosId, p.eos_id)
      : or(eq(players.eosId, p.eos_id), eq(players.steamId64, steamBigint));
  const rows = await db
    .select({
      id: players.id,
      steamId64: players.steamId64,
      eosId: players.eosId,
      steamEosConflict: players.steamEosConflict,
    })
    .from(players)
    .where(matchClause);
  const eosRow = rows.find((row) => row.eosId === p.eos_id);
  const steamRow =
    steamBigint === null ? undefined : rows.find((row) => row.steamId64 === steamBigint);
  const row = eosRow ?? steamRow;
  if (!row) return null;
  return { row, steamHeldElsewhere: steamRow !== undefined && steamRow.id !== row.id };
}

/** Creates or updates one player in the caller's transaction; returns its `players.id`. */
async function upsertPlayer(db: DatabaseClient, p: RconPlayer): Promise<string> {
  const normalised = normalizePlayerName(p.name);
  const steamBigint = p.steam_id64 ? BigInt(p.steam_id64) : null;

  let identity = await lookupIdentity(db, p, steamBigint);
  if (!identity) {
    const playerId = uuidv7();
    const inserted = await db
      .insert(players)
      .values({
        id: playerId,
        steamId64: steamBigint,
        eosId: p.eos_id,
        canonicalName: p.name,
        canonicalNameNormalized: normalised,
      })
      .onConflictDoNothing()
      .returning({ id: players.id });

    if (inserted.length > 0) {
      await db.insert(playerNameHistory).values({
        playerId,
        name: p.name,
        nameNormalized: normalised,
      });
      await writeSystemAudit(db, 'player.created', playerId, {
        steam_id64: p.steam_id64,
        eos_id: p.eos_id,
        canonical_name: p.name,
      });
      return playerId;
    }

    // A concurrent writer (log-ingest's connect handler) created the row
    // between the lookup and the insert; fold onto it.
    identity = await lookupIdentity(db, p, steamBigint);
    if (!identity)
      throw new Error(`player insert conflicted but no row matches eos_id=${p.eos_id}`);
  }

  const { row, steamHeldElsewhere } = identity;
  const playerId = row.id;
  const updates: Record<string, unknown> = {
    lastSeenAt: new Date(),
    updatedAt: new Date(),
    canonicalName: p.name,
    canonicalNameNormalized: normalised,
  };

  if (!row.eosId && p.eos_id) {
    updates.eosId = p.eos_id;
  }

  const linkSteam = !row.steamId64 && steamBigint !== null && !steamHeldElsewhere;
  if (linkSteam) {
    updates.steamId64 = steamBigint;
  }
  const raiseConflict = steamHeldElsewhere && !row.steamEosConflict;
  if (raiseConflict) {
    updates.steamEosConflict = true;
  }

  await db.update(players).set(updates).where(eq(players.id, playerId));

  if (updates.eosId) {
    await enqueueAdminsCfgSyncForLinkedPlayer(db, playerId, {
      reason: 'player.eos_linked',
      actor_player_id: null,
      enqueued_at: new Date().toISOString(),
      request_id: `player-eos-link:${playerId}`,
    });
  }

  await db
    .insert(playerNameHistory)
    .values({ playerId, name: p.name, nameNormalized: normalised })
    .onConflictDoUpdate({
      target: [playerNameHistory.playerId, playerNameHistory.nameNormalized],
      set: {
        lastSeenAt: new Date(),
        observationCount: sql`${playerNameHistory.observationCount} + 1`,
      },
    });

  // Audit rows last: the audit_log trigger holds a global advisory lock until
  // the caller's transaction commits.
  if (linkSteam) {
    await writeSystemAudit(db, 'player.steam_linked', playerId, {
      steam_id64: p.steam_id64,
      eos_id: p.eos_id,
    });
  }
  if (raiseConflict) {
    await writeSystemAudit(db, 'player.eos_steam_conflict', playerId, {
      eos_id: p.eos_id,
      stored_steam_id64: row.steamId64?.toString() ?? null,
      observed_steam_id64: p.steam_id64,
    });
  }
  return playerId;
}

/**
 * Accrue per-kit playtime (DOSSIER-3, issue #190) for the players online at
 * this `ListPlayers` poll, using one identity lookup and one multi-row upsert
 * per poll regardless of roster size (#971).
 *
 * The elapsed time since `prevPollAt` is attributed, per online player, to
 * the kit they currently hold (their `role` field normalized via
 * {@link normalizeRoleName}). Because the worker only observes role at poll
 * granularity, a role change is only detected at the next poll — the
 * accrued interval is an approximation bounded by the poll interval, which
 * is what the DOSSIER-3 acceptance criteria expect. Players with no
 * resolvable identity (should not normally happen once `upsertPlayers` has
 * run for the same poll) or a role that does not normalize to a known kit
 * (`null`/unrecognized role-string) accrue nothing.
 *
 * `prevPollAt` must be `null` on the first poll after a (re)connect — the
 * caller has no known-good starting instant for that interval, so nothing is
 * accrued and the interval is not fabricated. Intervals longer than
 * `2 * pollIntervalMs` (e.g. a delayed poll after backpressure) are clamped
 * to `pollIntervalMs` to avoid crediting downtime as playtime.
 *
 * @param db - Database client.
 * @param onlinePlayers - Players parsed from the current `ListPlayers` response.
 * @param prevPollAt - Timestamp of the previous successful poll for this
 *   supervisor connection, or `null` if this is the first poll since (re)connect.
 * @param nowPollAt - Timestamp of the current poll.
 * @param serverId - The `servers.id` this poll was taken against.
 * @param pollIntervalMs - The supervisor's configured poll interval, used to
 *   clamp abnormally long gaps between polls. Defaults to 30s.
 * @param knownPlayerIds - `players.id` by `eos_id` already resolved for this
 *   poll (the result of {@link upsertPlayers}); only players missing from it
 *   are looked up.
 */
export async function accruePlayerKitTime(
  db: DatabaseClient,
  onlinePlayers: RconPlayer[],
  prevPollAt: Date | null,
  nowPollAt: Date,
  serverId: string,
  pollIntervalMs: number = DEFAULT_POLL_INTERVAL_MS,
  knownPlayerIds?: ReadonlyMap<string, string>,
): Promise<void> {
  if (!prevPollAt) return;

  const elapsedMs = nowPollAt.getTime() - prevPollAt.getTime();
  if (elapsedMs <= 0) return;

  const clampedMs = elapsedMs > 2 * pollIntervalMs ? pollIntervalMs : elapsedMs;
  const deltaSeconds = Math.round(clampedMs / 1000);
  if (deltaSeconds <= 0) return;

  const kitPlayers = onlinePlayers.flatMap((p) => {
    const kit = normalizeRoleName(p.role);
    return kit ? [{ player: p, kit }] : [];
  });
  if (kitPlayers.length === 0) return;

  // At most one lookup for the whole roster instead of one per player (#971).
  const idByEos = await resolvePlayerIdsByEos(
    db,
    kitPlayers.map(({ player }) => player),
    knownPlayerIds,
  );

  // A player listed twice must contribute one row: ON CONFLICT cannot touch
  // the same target row twice within a single INSERT.
  const secondsByKey = new Map<string, { playerId: string; kit: string; seconds: number }>();
  for (const { player, kit } of kitPlayers) {
    const playerId = idByEos.get(player.eos_id);
    if (!playerId) continue;
    const key = `${playerId}:${kit}`;
    const entry = secondsByKey.get(key) ?? { playerId, kit, seconds: 0 };
    entry.seconds += deltaSeconds;
    secondsByKey.set(key, entry);
  }
  if (secondsByKey.size === 0) return;

  await db
    .insert(playerKitTime)
    .values(
      [...secondsByKey.values()].map(({ playerId, kit, seconds }) => ({
        playerId,
        kit,
        serverId,
        seconds,
        lastPlayedAt: nowPollAt,
      })),
    )
    .onConflictDoUpdate({
      target: [playerKitTime.playerId, playerKitTime.kit, playerKitTime.serverId],
      set: {
        seconds: sql`${playerKitTime.seconds} + excluded.seconds`,
        lastPlayedAt: nowPollAt,
      },
    });
}

/**
 * Adds one `ShowServerInfo` `PublicQueue_I` sample to the day's tally of a server
 * (`server_queue_daily`, #273): one more sample, the queue added to the sum, the peak raised when
 * this queue is the largest of the UTC day of `polledAt`. The upsert is atomic, so concurrent polls
 * never lose a sample. Queued players are not in `ListPlayers`, so this is the only place the queue
 * length is observed.
 *
 * @param db - Database client.
 * @param serverId - The `servers.id` the poll was taken against.
 * @param polledAt - Instant of the poll; its UTC day is the tally's day.
 * @param queue - The reported queue length; anything but a non-negative integer (the reply omitted
 *   the field, or it was unreadable) is not a sample and writes nothing.
 * @returns `true` when a sample was recorded.
 */
export async function recordQueueSample(
  db: DatabaseClient,
  serverId: string,
  polledAt: Date,
  queue: number | null,
): Promise<boolean> {
  if (queue === null || !Number.isSafeInteger(queue) || queue < 0) return false;

  await db
    .insert(serverQueueDaily)
    .values({
      serverId,
      day: polledAt.toISOString().slice(0, 10),
      sampleCount: 1,
      queueSum: queue,
      queuePeak: queue,
    })
    .onConflictDoUpdate({
      target: [serverQueueDaily.serverId, serverQueueDaily.day],
      set: {
        sampleCount: sql`${serverQueueDaily.sampleCount} + 1`,
        queueSum: sql`${serverQueueDaily.queueSum} + excluded.queue_sum`,
        queuePeak: sql`greatest(${serverQueueDaily.queuePeak}, excluded.queue_peak)`,
      },
    });
  return true;
}

/**
 * Longest stretch of unobserved time, expressed in poll intervals, that a
 * newly opened session may be backdated by. The roster's `first_seen_at` is
 * kept across an RCON reconnect, so without this clamp a reconnect would
 * credit the whole offline gap as play time.
 */
const MAX_BACKDATE_POLL_INTERVALS = 2;

export interface ReconcilePlayerSessionsInput {
  /** `servers.id` the roster was polled against. */
  serverId: string;
  /** Players parsed from the current `ListPlayers` response. */
  onlinePlayers: RconPlayer[];
  /** Instant of this poll; the close timestamp for players who have left. */
  pollAt: Date;
  /**
   * Close timestamp for players missing from this roster, when it is earlier than `pollAt`: the
   * first roster after an RCON outage passes the last instant the previous roster was seen, so a
   * player who left during the outage is not credited the unobserved time. Defaults to `pollAt`.
   */
  closedAt?: Date;
  /** `eos_id` → roster `first_seen_at` (ISO), from {@link buildRoster}. */
  firstSeenByEosId?: Map<string, string>;
  /** Mode to open new sessions in; `seed` while the server is seeding. */
  mode?: SessionMode;
  /** Supervisor poll cadence, used to clamp how far a session is backdated. */
  pollIntervalMs?: number;
  /**
   * `players.id` by `eos_id` already resolved for this poll (the result of
   * {@link upsertPlayers}); only players missing from it are looked up.
   */
  knownPlayerIds?: ReadonlyMap<string, string>;
}

export interface ReconcilePlayerSessionsResult {
  /** Sessions opened for online players that had none. */
  opened: number;
  /** Open sessions closed because their player is no longer on the roster. */
  closed: number;
  /** Sessions that were already open and stay open because their player is still on the roster. */
  resumed: number;
}

/**
 * Reconciles `player_sessions` for one server against a `ListPlayers`
 * snapshot: opens a session for every online player that has none, and closes
 * the open sessions of players who are no longer on the roster.
 *
 * The snapshot — not the log stream — is the source of truth for presence:
 * every poll is a full roster, so a dropped log tail or a missed disconnect
 * line self-heals at the next poll instead of leaving a session open forever.
 *
 * Sessions are opened at the roster's `first_seen_at` when it is known, so a
 * player who joined between polls is not charged the full poll interval; the
 * backdate is clamped to {@link MAX_BACKDATE_POLL_INTERVALS} poll intervals so
 * a stale first-seen entry (kept across an RCON reconnect) cannot credit
 * offline time.
 *
 * @param db - Database client.
 * @param input - Server, roster snapshot, poll instant, and open mode.
 * @returns Counts of sessions opened, closed and kept open by this reconcile.
 */
export async function reconcilePlayerSessions(
  db: DatabaseClient,
  input: ReconcilePlayerSessionsInput,
): Promise<ReconcilePlayerSessionsResult> {
  const { serverId, onlinePlayers, pollAt } = input;
  const closedAt = input.closedAt ?? pollAt;
  const mode = input.mode ?? 'online';
  const pollIntervalMs = input.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const idByEos = await resolvePlayerIdsByEos(db, onlinePlayers, input.knownPlayerIds);
  const onlineIds = new Map<string, string>();
  for (const p of onlinePlayers) {
    const id = idByEos.get(p.eos_id);
    if (id) onlineIds.set(id, p.eos_id);
  }

  const closed = await db
    .update(playerSessions)
    .set({
      disconnectedAt: closedAt,
      durationSeconds: closedDurationSeconds(closedAt),
      closedReason: 'disconnect',
    })
    .where(
      and(
        eq(playerSessions.serverId, serverId),
        isNull(playerSessions.disconnectedAt),
        onlineIds.size > 0 ? notInArray(playerSessions.playerId, [...onlineIds.keys()]) : undefined,
      ),
    )
    .returning({ id: playerSessions.id });

  if (onlineIds.size === 0) return { opened: 0, closed: closed.length, resumed: 0 };

  const openRows = await db
    .select({ playerId: playerSessions.playerId })
    .from(playerSessions)
    .where(and(eq(playerSessions.serverId, serverId), isNull(playerSessions.disconnectedAt)));
  const alreadyOpen = new Set(openRows.map((row) => row.playerId));

  const earliestMs = pollAt.getTime() - MAX_BACKDATE_POLL_INTERVALS * pollIntervalMs;
  const toOpen = [...onlineIds]
    .filter(([playerId]) => !alreadyOpen.has(playerId))
    .map(([playerId, eosId]) => ({
      playerId,
      serverId,
      connectedAt: connectedAtFor(input.firstSeenByEosId?.get(eosId), earliestMs, pollAt),
      mode,
    }));
  if (toOpen.length === 0) return { opened: 0, closed: closed.length, resumed: alreadyOpen.size };

  await db.insert(playerSessions).values(toOpen);
  return { opened: toOpen.length, closed: closed.length, resumed: alreadyOpen.size };
}

/**
 * Closes every open session of one server — used when the RCON connection
 * drops or the supervisor stops, so players are not left "online" forever
 * while presence queries extrapolate an open session up to `now()`.
 *
 * @param db - Database client.
 * @param serverId - `servers.id` whose sessions are closed.
 * @param closedAt - Close instant; pass the last successful poll, not `now`,
 *   so the unobserved gap since that poll is not credited as play time.
 * @param reason - `closed_reason` to record.
 * @returns Number of sessions closed.
 */
export async function closeServerSessions(
  db: DatabaseClient,
  serverId: string,
  closedAt: Date,
  reason: ClosedReason = 'disconnect',
): Promise<number> {
  const closed = await db
    .update(playerSessions)
    .set({
      disconnectedAt: closedAt,
      durationSeconds: closedDurationSeconds(closedAt),
      closedReason: reason,
    })
    .where(and(eq(playerSessions.serverId, serverId), isNull(playerSessions.disconnectedAt)))
    .returning({ id: playerSessions.id });
  return closed.length;
}

function closedDurationSeconds(closedAt: Date) {
  return sql<number>`GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (${closedAt.toISOString()}::timestamptz - ${playerSessions.connectedAt}))))::int`;
}

function connectedAtFor(firstSeenAt: string | undefined, earliestMs: number, pollAt: Date): Date {
  const firstSeenMs = firstSeenAt ? Date.parse(firstSeenAt) : Number.NaN;
  if (!Number.isFinite(firstSeenMs)) return pollAt;
  return new Date(Math.min(pollAt.getTime(), Math.max(earliestMs, firstSeenMs)));
}

/**
 * Resolves roster entries to `players.id`, keyed by `eos_id` (an eos match wins
 * over a steam one). Entries already in `known` are not looked up again; the
 * rest cost one query. Entries with no `players` row are absent from the result.
 */
async function resolvePlayerIdsByEos(
  db: DatabaseClient,
  roster: RconPlayer[],
  known: ReadonlyMap<string, string> = new Map(),
): Promise<Map<string, string>> {
  const resolved = new Map<string, string>();
  const unresolved: RconPlayer[] = [];
  for (const p of roster) {
    const knownId = known.get(p.eos_id);
    if (knownId) resolved.set(p.eos_id, knownId);
    else unresolved.push(p);
  }
  if (unresolved.length === 0) return resolved;

  const eosIds = unresolved.map((p) => p.eos_id);
  const steamIds = unresolved
    .filter((p) => p.steam_id64)
    .map((p) => BigInt(p.steam_id64 as string));
  const rows = await db
    .select({ id: players.id, eosId: players.eosId, steamId64: players.steamId64 })
    .from(players)
    .where(
      or(
        inArray(players.eosId, eosIds),
        steamIds.length > 0 ? inArray(players.steamId64, steamIds) : undefined,
      ),
    );

  const byEos = new Map(rows.filter((r) => r.eosId).map((r) => [r.eosId as string, r.id]));
  const bySteam = new Map(
    rows.filter((r) => r.steamId64 !== null).map((r) => [String(r.steamId64), r.id]),
  );
  for (const p of unresolved) {
    const id = byEos.get(p.eos_id) ?? (p.steam_id64 ? bySteam.get(p.steam_id64) : undefined);
    if (id) resolved.set(p.eos_id, id);
  }
  return resolved;
}
