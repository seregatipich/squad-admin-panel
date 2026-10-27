import type { PlayerIdCache } from '@squad/chat-ingest';
import {
  applyCombatEventsToDossier,
  type CombatEventType,
  combatEvents,
  type DatabaseClient,
  type DossierCombatEvent,
  events,
  playerNameHistory,
  players,
} from '@squad/db';
import { normalizePlayerName } from '@squad/shared-config';
import { eq, or, type SQL } from 'drizzle-orm';
import { v5 as uuidv5 } from 'uuid';
import {
  type CombatIdentity,
  type CombatKind,
  type CombatRecordCommand,
  classifyDeathCause,
  type DeathCauseKind,
  detectTeamkill,
  isPawnCause,
  type RosterTeamMember,
  type VehicleEventKind,
  type VehicleRecordCommand,
} from '../parser/combat.js';
import { createPlayerWithHistory, isUniqueViolation } from '../player-identity/create-player.js';
import { CombatLookups } from './lookups.js';

export const LIVE_BUS_CHANNEL = 'live-bus';
const COMBAT_EVENT_NAMESPACE = '2a7c1f6e-9b3d-4c8a-8e5f-1d6b0a4c9e73';

/**
 * DOSSIER-2 (#189): maps the log-ingest command kinds to the `combat_events`
 * `event_type` domain so the raw feed and the dossier aggregates share one
 * vocabulary. `vehicle_damage` folds into the generic `damage` type (weapon
 * damage dealt to a vehicle); `combat_revive`/`combat_wound` are recorded but
 * do not move any aggregate.
 */
const COMBAT_KIND_TO_EVENT_TYPE: Record<CombatKind, CombatEventType> = {
  combat_death: 'death',
  combat_damage: 'damage',
  combat_wound: 'wound',
  combat_revive: 'revive',
};
const VEHICLE_KIND_TO_EVENT_TYPE: Record<VehicleEventKind, CombatEventType> = {
  vehicle_destroyed: 'vehicle_destroyed',
  vehicle_damage: 'damage',
};

export interface CombatRedis {
  get(key: string): Promise<string | null>;
  publish(channel: string, message: string): Promise<unknown>;
}

export interface HandleCombatResult {
  eventId: string;
  kind: CombatRecordCommand['kind'];
  inserted: boolean;
  attackerPlayerId: string | null;
  victimPlayerId: string | null;
  isTeamkill: boolean;
  matchId: string | null;
}

interface IdentityMatch {
  id: string;
  eosId: string | null;
  steamId64: bigint | null;
  /** The EOS id and SteamID belong to two different `players` rows. */
  conflicting: boolean;
}

/**
 * Finds the player row for an EOS id and/or SteamID. Each column is unique,
 * so at most two rows match; when they differ (an EOS-only row and a
 * Steam-only row for the same person), the EOS row wins and the match is
 * flagged `conflicting` so no backfill tries to merge them.
 */
async function resolveByIdentity(
  db: DatabaseClient,
  identity: { eosId: string | null; steamId64: string | null },
): Promise<IdentityMatch | null> {
  const filters: SQL[] = [];
  if (identity.eosId) filters.push(eq(players.eosId, identity.eosId));
  if (identity.steamId64) filters.push(eq(players.steamId64, BigInt(identity.steamId64)));
  if (filters.length === 0) return null;
  const rows = await db
    .select({ id: players.id, eosId: players.eosId, steamId64: players.steamId64 })
    .from(players)
    .where(filters.length === 1 ? filters[0] : or(...filters))
    .limit(2);
  if (rows.length === 0) return null;
  const byEos = identity.eosId ? rows.find((row) => row.eosId === identity.eosId) : undefined;
  const chosen = byEos ?? rows[0];
  if (!chosen) return null;
  return { ...chosen, conflicting: rows.length > 1 };
}

/**
 * Resolves a player from a bare display name, which is how the log names a
 * victim. Returns `null` rather than guessing when the name is ambiguous: two
 * players currently carry it, or (with no current holder) more than one
 * player has used it before. A wrong guess would pin teamkills and deaths on
 * someone else.
 */
async function resolveByName(db: DatabaseClient, rawName: string): Promise<string | null> {
  const normalized = normalizePlayerName(rawName);
  if (!normalized) return null;
  const direct = await db
    .select({ id: players.id })
    .from(players)
    .where(eq(players.canonicalNameNormalized, normalized))
    .limit(2);
  if (direct.length > 1) return null;
  if (direct[0]) return direct[0].id;
  const historical = await db
    .selectDistinct({ id: playerNameHistory.playerId })
    .from(playerNameHistory)
    .where(eq(playerNameHistory.nameNormalized, normalized))
    .limit(2);
  return historical.length === 1 ? (historical[0]?.id ?? null) : null;
}

/** The attacker token `Wound()`/`Die()` lines carry: a PlayerController instance, not a display name. */
const CONTROLLER_TOKEN = /PlayerController\w*_C_\d+$/;

/**
 * Picks the name a new player is created with. Wound and death lines name the attacker by its
 * PlayerController (`BP_PlayerController_C_2130401015`), which must not become the canonical
 * name: the roster entry with the same EOS id or SteamID supplies the real one, and without it
 * the EOS id (or SteamID) stands in until the RCON sync renames the player.
 */
function nameForNewPlayer(identity: CombatIdentity, roster: RosterTeamMember[]): string {
  if (!CONTROLLER_TOKEN.test(identity.name)) return identity.name;
  const member = roster.find(
    (candidate) =>
      candidate.name &&
      ((identity.eosId && candidate.eos_id === identity.eosId) ||
        (identity.steamId64 && String(candidate.steam_id64) === identity.steamId64)),
  );
  return member?.name || identity.eosId || identity.steamId64 || identity.name;
}

async function createPlayer(
  db: DatabaseClient,
  identity: CombatIdentity,
  roster: RosterTeamMember[],
): Promise<string | null> {
  const created = await createPlayerWithHistory(
    db,
    { ...identity, name: nameForNewPlayer(identity, roster) },
    'log-ingest-combat',
  );
  if (created) return created;
  const existing = await resolveByIdentity(db, {
    eosId: identity.eosId,
    steamId64: identity.steamId64,
  });
  return existing?.id ?? null;
}

/**
 * Fills a missing EOS id or SteamID on an existing player. Best-effort: when
 * the identity is split across two rows, or a concurrent writer claimed the
 * id first (unique violation), the row is left as is — the combat event is
 * still recorded against the resolved player instead of being dropped.
 */
async function backfillIdentity(
  db: DatabaseClient,
  existing: IdentityMatch,
  identity: CombatIdentity,
): Promise<void> {
  if (existing.conflicting) return;
  const updates: Record<string, unknown> = {};
  if (!existing.eosId && identity.eosId) updates.eosId = identity.eosId;
  if (!existing.steamId64 && identity.steamId64) updates.steamId64 = BigInt(identity.steamId64);
  if (Object.keys(updates).length === 0) return;
  updates.updatedAt = new Date();
  try {
    await db.update(players).set(updates).where(eq(players.id, existing.id));
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
  }
}

/**
 * Supplies ids for a combatant the log names without any, from the live
 * roster: exactly one roster member with that name gives its EOS id/SteamID,
 * several make the name ambiguous (`null`), none leaves the name as is.
 */
function identityFromRoster(
  identity: CombatIdentity,
  roster: RosterTeamMember[],
): CombatIdentity | null {
  if (identity.eosId || identity.steamId64) return identity;
  const normalized = normalizePlayerName(identity.name);
  const onRoster = roster.filter(
    (member) => member.name && normalizePlayerName(member.name) === normalized,
  );
  if (onRoster.length > 1) return null;
  const member = onRoster[0];
  if (!member || (!member.eos_id && !member.steam_id64)) return identity;
  return {
    eosId: member.eos_id ?? null,
    steamId64: member.steam_id64 ? String(member.steam_id64) : null,
    name: identity.name,
  };
}

async function resolveOrCreatePlayer(
  db: DatabaseClient,
  playerIds: PlayerIdCache,
  combatant: CombatIdentity | null,
  roster: RosterTeamMember[] = [],
): Promise<string | null> {
  if (!combatant) return null;
  const identity = identityFromRoster(combatant, roster);
  if (!identity) return null;
  const hasIds = Boolean(identity.eosId || identity.steamId64);
  if (!hasIds) return resolveByName(db, identity.name);

  const cached = playerIds.lookup(identity);
  if (cached) return cached;
  const existing = await resolveByIdentity(db, {
    eosId: identity.eosId,
    steamId64: identity.steamId64,
  });
  let playerId: string | null;
  if (existing) {
    await backfillIdentity(db, existing, identity);
    playerId = existing.id;
  } else {
    playerId = await createPlayer(db, identity, roster);
  }
  if (playerId) playerIds.remember(identity, playerId);
  return playerId;
}

function deterministicEventId(command: CombatRecordCommand): string {
  const key = [
    command.serverId,
    command.kind,
    command.ts,
    command.tick,
    command.attacker?.name ?? '',
    command.victim.name,
    command.weapon ?? '',
    command.damage ?? '',
  ].join('|');
  return uuidv5(key, COMBAT_EVENT_NAMESPACE);
}

/**
 * The weapon a combat row is recorded with. A death caused by the victim's pawn takes the weapon of
 * the wound that downed the victim ({@link CombatRecordCommand.resolvedWeapon}); a wound caused by a
 * pawn class names no weapon at all. Otherwise the raw `caused by` token is kept.
 */
function recordedWeapon(command: CombatRecordCommand): string | null {
  if (command.resolvedWeapon) return command.resolvedWeapon;
  if (command.kind === 'combat_wound' && isPawnCause(command.weapon)) return null;
  return command.weapon;
}

function buildPayload(
  command: CombatRecordCommand,
  attackerPlayerId: string | null,
  victimPlayerId: string | null,
  isTeamkill: boolean,
  matchId: string | null,
  causeKind: DeathCauseKind | null,
): Record<string, unknown> {
  if (command.kind === 'combat_revive') {
    return {
      match_id: matchId,
      medic_player_id: attackerPlayerId,
      revived_player_id: victimPlayerId,
      medic_name: command.attacker?.name ?? null,
      revived_name: command.victim.name,
    };
  }
  return {
    match_id: matchId,
    attacker_player_id: attackerPlayerId,
    victim_player_id: victimPlayerId,
    attacker_name: command.attacker?.name ?? null,
    victim_name: command.victim.name,
    weapon: recordedWeapon(command),
    ...(recordedWeapon(command) !== command.weapon ? { cause: command.weapon } : {}),
    damage: command.damage,
    attacker_vehicle: command.attackerVehicle,
    ...(command.attackerPawn ? { attacker_pawn: command.attackerPawn } : {}),
    is_teamkill: isTeamkill,
    is_suicide: command.isSuicide,
    ...(causeKind ? { cause_kind: causeKind } : {}),
  };
}

/** One combat or vehicle log line waiting to be recorded. */
export type CombatLine =
  | { type: 'combat'; command: CombatRecordCommand }
  | { type: 'vehicle'; command: VehicleRecordCommand };

/** The outcome of recording one {@link CombatLine}. */
export type CombatLineResult = HandleCombatResult | HandleVehicleResult;

/**
 * A line resolved to everything its inserts and live frame need, so that a
 * batch of them can be written with one statement per table.
 */
interface PreparedLine {
  eventId: string;
  eventRow: typeof events.$inferInsert;
  combatRow: typeof combatEvents.$inferInsert;
  dossierEvent: DossierCombatEvent;
  frame: { type: 'combat.event' | 'combat.vehicle'; data: Record<string, unknown> };
  result: CombatLineResult;
}

async function prepareCombat(
  db: DatabaseClient,
  redis: CombatRedis | null,
  command: CombatRecordCommand,
  lookups: CombatLookups,
): Promise<PreparedLine> {
  const occurredAt = new Date(command.ts);
  const { members: roster, teamIndex } = await lookups.roster(redis, command.serverId);
  const attackerPlayerId = await resolveOrCreatePlayer(
    db,
    lookups.playerIds,
    command.attacker,
    roster,
  );
  const victimPlayerId = await resolveOrCreatePlayer(db, lookups.playerIds, command.victim, roster);
  // The parser's isSuicide only has the two combatants' names/ids to compare
  // (Squad's Wound/Die lines never carry a victim id segment — see
  // parser/combat.ts), so it can miss a self-damage line whose attacker
  // segment is a controller name that differs from the victim's display
  // name. Once both sides resolve to the same DB player row, treat it as a
  // suicide regardless, so it is never counted as a teamkill (#63 finding 922).
  const isSuicide =
    command.isSuicide || (attackerPlayerId !== null && attackerPlayerId === victimPlayerId);

  // A wound whose cause is a pawn class and that did no damage is a state change, not a hit with
  // a weapon (#195): it must not become a teamkill.
  const isNonWeaponWound =
    command.kind === 'combat_wound' && isPawnCause(command.weapon) && (command.damage ?? 0) <= 0;
  const isTeamkill = !isSuicide && !isNonWeaponWound && detectTeamkill(command, teamIndex);
  const matchId = await lookups.matchId(db, command.serverId, occurredAt);
  const weapon = recordedWeapon(command);
  const causeKind =
    command.kind === 'combat_death'
      ? classifyDeathCause(command.attacker, command.weapon, attackerPlayerId !== null)
      : null;

  const eventId = deterministicEventId(command);
  const eventType = COMBAT_KIND_TO_EVENT_TYPE[command.kind];
  return {
    eventId,
    eventRow: {
      eventId,
      serverId: command.serverId,
      occurredAt,
      kind: command.kind,
      version: 1,
      actorKind: 'system',
      actorId: attackerPlayerId,
      correlationId: matchId,
      payload: buildPayload(
        { ...command, isSuicide },
        attackerPlayerId,
        victimPlayerId,
        isTeamkill,
        matchId,
        causeKind,
      ),
    },
    combatRow: {
      eventType,
      serverId: command.serverId,
      matchUuid: matchId,
      attackerPlayerId,
      victimPlayerId,
      victimVehicle: null,
      attackerVehicle: command.attackerVehicle,
      weapon: weapon,
      damage: command.damage != null ? String(command.damage) : null,
      attackerKit: null,
      isTeamkill,
      occurredAt,
    },
    dossierEvent: {
      eventType,
      attackerPlayerId,
      victimPlayerId,
      weapon: weapon,
      attackerVehicle: command.attackerVehicle,
      victimVehicle: null,
      damage: command.damage,
      isTeamkill,
      occurredAt,
    },
    frame: {
      type: 'combat.event',
      data: {
        server_id: command.serverId,
        match_id: matchId,
        kind: command.kind,
        attacker_player_id: attackerPlayerId,
        victim_player_id: victimPlayerId,
        weapon: weapon,
        damage: command.damage,
        attacker_vehicle: command.attackerVehicle,
        is_teamkill: isTeamkill,
        is_suicide: isSuicide,
        occurred_at: occurredAt.toISOString(),
      },
    },
    result: {
      eventId,
      kind: command.kind,
      inserted: false,
      attackerPlayerId,
      victimPlayerId,
      isTeamkill,
      matchId,
    },
  };
}

export interface HandleVehicleResult {
  eventId: string;
  kind: VehicleRecordCommand['kind'];
  inserted: boolean;
  attackerPlayerId: string | null;
  victimVehicle: string;
  attackerVehicle: string | null;
  matchId: string | null;
}

function deterministicVehicleEventId(command: VehicleRecordCommand): string {
  const key = [
    command.serverId,
    command.kind,
    command.ts,
    command.tick,
    command.attacker?.name ?? '',
    command.victimVehicle,
    command.weapon ?? '',
    command.damage ?? '',
  ].join('|');
  return uuidv5(key, COMBAT_EVENT_NAMESPACE);
}

async function prepareVehicle(
  db: DatabaseClient,
  command: VehicleRecordCommand,
  lookups: CombatLookups,
): Promise<PreparedLine> {
  const occurredAt = new Date(command.ts);
  const attackerPlayerId = await resolveOrCreatePlayer(db, lookups.playerIds, command.attacker);
  const matchId = await lookups.matchId(db, command.serverId, occurredAt);
  const eventId = deterministicVehicleEventId(command);
  const eventType = VEHICLE_KIND_TO_EVENT_TYPE[command.kind];
  // Vehicle victims are not players, so victim_player_id is NULL.
  return {
    eventId,
    eventRow: {
      eventId,
      serverId: command.serverId,
      occurredAt,
      kind: command.kind,
      version: 1,
      actorKind: 'system',
      actorId: attackerPlayerId,
      correlationId: matchId,
      payload: {
        match_id: matchId,
        attacker_player_id: attackerPlayerId,
        attacker_name: command.attacker?.name ?? null,
        victim_vehicle: command.victimVehicle,
        attacker_vehicle: command.attackerVehicle,
        ...(command.attackerPawn ? { attacker_pawn: command.attackerPawn } : {}),
        weapon: command.weapon,
        damage: command.damage,
      },
    },
    combatRow: {
      eventType,
      serverId: command.serverId,
      matchUuid: matchId,
      attackerPlayerId,
      victimPlayerId: null,
      victimVehicle: command.victimVehicle,
      attackerVehicle: command.attackerVehicle,
      weapon: command.weapon,
      damage: command.damage != null ? String(command.damage) : null,
      attackerKit: null,
      isTeamkill: false,
      occurredAt,
    },
    dossierEvent: {
      eventType,
      attackerPlayerId,
      victimPlayerId: null,
      weapon: command.weapon,
      attackerVehicle: command.attackerVehicle,
      victimVehicle: command.victimVehicle,
      damage: command.damage,
      isTeamkill: false,
      occurredAt,
    },
    frame: {
      type: 'combat.vehicle',
      data: {
        server_id: command.serverId,
        match_id: matchId,
        kind: command.kind,
        attacker_player_id: attackerPlayerId,
        victim_vehicle: command.victimVehicle,
        attacker_vehicle: command.attackerVehicle,
        weapon: command.weapon,
        damage: command.damage,
        occurred_at: occurredAt.toISOString(),
      },
    },
    result: {
      eventId,
      kind: command.kind,
      inserted: false,
      attackerPlayerId,
      victimVehicle: command.victimVehicle,
      attackerVehicle: command.attackerVehicle,
      matchId,
    },
  };
}

/**
 * Writes the prepared lines in one transaction: one multi-row insert into
 * `events` (the envelope, and the idempotency guard: its `(event_id,
 * occurred_at)` key skips a line that was recorded before), then one into
 * `combat_events` and one dossier fold, both only for the lines the first
 * insert accepted, so a redelivered line is never counted twice. A line whose
 * event id already appears earlier in the batch is such a duplicate too.
 *
 * @returns The event ids that were inserted, i.e. were not replays.
 */
async function persistLines(db: DatabaseClient, lines: PreparedLine[]): Promise<Set<string>> {
  const firstOfEachEvent = [...new Map(lines.map((line) => [line.eventId, line])).values()];
  const insertedIds = new Set<string>();
  await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(events)
      .values(firstOfEachEvent.map((line) => line.eventRow))
      .onConflictDoNothing({ target: [events.eventId, events.occurredAt] })
      .returning({ eventId: events.eventId });
    for (const row of inserted) insertedIds.add(row.eventId);

    const fresh = firstOfEachEvent.filter((line) => insertedIds.has(line.eventId));
    if (fresh.length === 0) return;
    await tx.insert(combatEvents).values(fresh.map((line) => line.combatRow));
    await applyCombatEventsToDossier(
      tx,
      fresh.map((line) => line.dossierEvent),
    );
  });
  return insertedIds;
}

/** Options of {@link recordCombatBatch}. */
export interface RecordCombatOptions {
  /**
   * The caches behind the per-line lookups. Omitted, nothing is reused across
   * calls (every call reads the roster and the match afresh).
   */
  lookups?: CombatLookups | undefined;
  /**
   * Receives a live-bus publish failure. The events are already committed when
   * a frame is published, so the failure never undoes them. Omitted, the first
   * failure is thrown once every frame has been attempted.
   */
  onPublishError?: (err: unknown) => void;
}

/**
 * Records combat and vehicle log lines: resolves each line's players, match and
 * teamkill flag in order, then writes them all in a single transaction (see
 * {@link persistLines}) and publishes a `combat.event` / `combat.vehicle` frame
 * on the live bus for every line that was newly recorded, in line order.
 *
 * DOSSIER-2 (#189): the events envelope, the typed `combat_events` row and the
 * dossier aggregate fold commit atomically. The resolved match goes to
 * `combat_events.match_uuid`; the legacy bigint `match_id` is never written.
 *
 * @param db - Database client.
 * @param redis - Roster reader and live-bus publisher; `null` skips both.
 * @param lines - The lines, oldest first; `[]` is a no-op.
 * @param options - See {@link RecordCombatOptions}.
 * @returns One result per line, in order; `inserted` is false for a replay.
 */
export async function recordCombatBatch(
  db: DatabaseClient,
  redis: CombatRedis | null,
  lines: readonly CombatLine[],
  options: RecordCombatOptions = {},
): Promise<CombatLineResult[]> {
  if (lines.length === 0) return [];
  const lookups = options.lookups ?? new CombatLookups({ rosterTtlMs: 0, matchTtlMs: 0 });
  const prepared: PreparedLine[] = [];
  for (const line of lines) {
    prepared.push(
      line.type === 'combat'
        ? await prepareCombat(db, redis, line.command, lookups)
        : await prepareVehicle(db, line.command, lookups),
    );
  }

  const insertedIds = await persistLines(db, prepared);
  const recorded = new Set<string>();
  const fresh = prepared.filter((line) => {
    const isFirstInsert = insertedIds.has(line.eventId) && !recorded.has(line.eventId);
    if (isFirstInsert) recorded.add(line.eventId);
    line.result.inserted = isFirstInsert;
    return isFirstInsert;
  });

  if (redis) {
    const published = await Promise.allSettled(
      fresh.map((line) =>
        redis.publish(
          LIVE_BUS_CHANNEL,
          JSON.stringify({ ...line.frame, ts: new Date().toISOString() }),
        ),
      ),
    );
    for (const outcome of published) {
      if (outcome.status !== 'rejected') continue;
      if (!options.onPublishError) throw outcome.reason;
      options.onPublishError(outcome.reason);
    }
  }
  return prepared.map((line) => line.result);
}

/**
 * Records one combat line; see {@link recordCombatBatch}.
 *
 * @param lookups - Optional caches shared across calls.
 */
export async function handleCombat(
  db: DatabaseClient,
  redis: CombatRedis | null,
  command: CombatRecordCommand,
  lookups?: CombatLookups,
): Promise<HandleCombatResult> {
  const [result] = await recordCombatBatch(db, redis, [{ type: 'combat', command }], { lookups });
  return result as HandleCombatResult;
}

/**
 * Records one vehicle line; see {@link recordCombatBatch}.
 *
 * @param lookups - Optional caches shared across calls.
 */
export async function handleVehicle(
  db: DatabaseClient,
  redis: CombatRedis | null,
  command: VehicleRecordCommand,
  lookups?: CombatLookups,
): Promise<HandleVehicleResult> {
  const [result] = await recordCombatBatch(db, redis, [{ type: 'vehicle', command }], { lookups });
  return result as HandleVehicleResult;
}
