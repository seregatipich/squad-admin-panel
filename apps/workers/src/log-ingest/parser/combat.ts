/**
 * Squad combat event parsing (COMBAT-1).
 *
 * Extends the log-ingest parser with the four player-combat events Squad writes
 * to `SquadGame.log`: damage (`LogSquad ActualDamage`), wound
 * (`LogSquadTrace ASQSoldier::Wound`), death (`LogSquadTrace ASQSoldier::Die`)
 * and revive (`LogSquad … has revived …`). The wire grammar follows the SquadJS
 * log-parser (`Team-Silver-Sphere/SquadJS`, `squad-server/log-parser/`). Only the
 * wound and die rules are validated against a live server (tens of thousands of
 * stored rows); the damage, possess and vehicle rules follow public parsers or
 * fixtures and are not captures from our servers, see the table in
 * docs/components/workers/log-ingest/flows.md. The regex constants below are the
 * one place to adjust; everything downstream (store, teamkill index) is format
 * independent.
 *
 * The pure functions here are deterministic and unit-tested with synthetic
 * fixtures, including suicide (attacker == victim), environmental/no-attacker
 * damage and bot/nil actors.
 */
import type { LogLine } from './patterns.js';

const COMBAT_DAMAGE_CATEGORY = 'LogSquad';
const COMBAT_TRACE_CATEGORY = 'LogSquadTrace';

export type CombatKind = 'combat_damage' | 'combat_wound' | 'combat_death' | 'combat_revive';

export interface CombatIdentity {
  eosId: string | null;
  steamId64: string | null;
  name: string;
}

export interface ParsedCombat {
  kind: CombatKind;
  ts: string;
  tick: number;
  attacker: CombatIdentity | null;
  victim: CombatIdentity;
  weapon: string | null;
  damage: number | null;
  isSuicide: boolean;
  attackerVehicle: string | null;
  /**
   * The weapon a death is credited to when `weapon` is the victim's own pawn class: the weapon of the
   * wound that downed the victim (#184). `weapon` keeps the raw `caused by` token so event ids and
   * replays do not change.
   */
  resolvedWeapon?: string | null;
}

export type VehicleEventKind = 'vehicle_destroyed' | 'vehicle_damage';

export interface ParsedVehicleEvent {
  kind: VehicleEventKind;
  ts: string;
  tick: number;
  attacker: CombatIdentity | null;
  victimVehicle: string;
  attackerVehicle: string | null;
  weapon: string | null;
  damage: number | null;
}

export interface ParsedPossess {
  identity: CombatIdentity;
  vehicle: string | null;
}

const COMBAT_IDS = /EOS:\s*(?<eos>[0-9a-f]{32})(?:\s+steam:\s*(?<steam>\d{17}))?/i;

// Squad prints the damage line as `... from <name> (Online IDs: ... | Player Controller ID: X)caused by
// <weapon>_C` (SquadJS `player-damaged.js`): no space before `caused by`, unlike the wound and die
// lines. The attacker may never contain an id block, so an id block this pattern cannot read makes
// the line fail to match instead of polluting the attacker name with it.
const DAMAGE =
  /^Player:(?<victim>.+?) ActualDamage=(?<damage>[0-9.]+) from (?<attacker>(?:(?! \(Online IDs:).)+?)(?: \(Online IDs:(?<ids>[^)]*)\))?\s*caused by (?<weapon>[A-Za-z0-9_.-]+)_C/;

const WOUND =
  /^\[DedicatedServer\](?:ASQSoldier::)?Wound\(\): Player:(?<victim>.+?) KillingDamage=-?(?<damage>[0-9.]+) from (?<attacker>.+?)(?: \(Online IDs:(?<ids>[^)]*)\))? caused by (?<weapon>[A-Za-z0-9_.-]+)_C/;

const DEATH =
  /^\[DedicatedServer\](?:ASQSoldier::)?Die\(\): Player:(?<victim>.+?) KillingDamage=-?(?<damage>[0-9.]+) from (?<attacker>.+?)(?: \(Online IDs:(?<ids>[^)]*)\))? caused by (?<weapon>[A-Za-z0-9_.-]+)_C/;

const REVIVE =
  /^(?<medic>.+?) \(Online IDs:(?<medicIds>[^)]*)\) has revived (?<revived>.+?) \(Online IDs:(?<revivedIds>[^)]*)\)/;

// Possess lines as the community parsers read them (SquadJS `player-possess.js`, `squad-logs`
// `playerPossess.ts` and `vehicleSeat.ts`): `LogSquadTrace: [DedicatedServer]ASQPlayerController::OnPossess():
// PC=<name> (Online IDs: ...) Pawn=<pawn>_C_<n>`, and for a vehicle seat `... (Online IDs: ...) Entered Vehicle
// Pawn=<pawn> (Asset Name = <asset>) ... Seat Number=<n>`. The bare `LogSquad: OnPossess(): ...` shape of
// the repository fixtures stays accepted. None of these shapes has been captured from the owner's servers.
const POSSESS =
  /^(?:\[DedicatedServer\](?:ASQPlayerController::)?)?OnPossess\(\): PC=(?<name>.+?) \(Online IDs:(?<ids>[^)]*)\)\s*(?:Entered Vehicle\s+)?Pawn=(?<pawn>[A-Za-z0-9_.-]+?)(?:_C)?(?:_\d+)?(?:\s.*)?$/;

const UNPOSSESS =
  /^(?:\[DedicatedServer\](?:ASQPlayerController::)?)?OnUnPossess\(\): PC=(?<name>.+?) \(Online IDs:(?<ids>[^)]*)\)/;

const SOLDIER_PAWN = /soldier/i;

const PAWN_CAUSE = /^BP_Soldiers?_/;

const NON_HUMAN_ACTOR = new Set(['nullptr', 'null', 'none', '']);

/**
 * True when the `caused by` token of a `Wound()` / `Die()` line is a soldier pawn class
 * (`BP_Soldier_RU_Medic`) instead of a weapon. Squad writes the victim's own pawn there when a
 * downed player bleeds out or is finished, so the token names nobody's weapon (#184, #195).
 */
export function isPawnCause(cause: string | null | undefined): boolean {
  return cause != null && PAWN_CAUSE.test(cause);
}

/** Who or what a death is attributed to; see {@link classifyDeathCause}. */
export type DeathCauseKind = 'player' | 'bleedout' | 'world' | 'ai' | 'unknown';

/** An AI bot's controller token, e.g. `SquidBotAIController_C_2145161476`. */
const AI_CONTROLLER = /AIController_C_\d+$/;

/**
 * Names the cause of a death so that a death with no credited player is distinguishable from one
 * whose attacker could not be looked up (#195 b).
 *
 * - `player`: the attacker is a player known to the panel.
 * - `bleedout`: `from nullptr` with the victim's own pawn as the cause, the way Squad writes a
 *   downed player who bleeds out after the instigator is lost.
 * - `world`: `from nullptr` with any other cause (fall, fire, a deployable).
 * - `ai`: the attacker is an AI bot controller (`SquidBotAIController_C_<n>`) that is no player.
 * - `unknown`: the line names an attacker the panel could not resolve to a player.
 *
 * The rule reads only what `events.payload` keeps (attacker name, resolved player, cause), so the
 * SQL of step H in `docs/operations/log-ingest-data-repair.md` gives old rows the same value; a
 * test runs that statement against the values this function writes.
 *
 * @param attacker - The attacker of the line; `null` for `nullptr`.
 * @param cause - The raw `caused by` token.
 * @param attackerResolved - Whether the attacker was resolved to a `players` row.
 */
export function classifyDeathCause(
  attacker: CombatIdentity | null,
  cause: string | null,
  attackerResolved: boolean,
): DeathCauseKind {
  if (!attacker) return isPawnCause(cause) ? 'bleedout' : 'world';
  if (attackerResolved) return 'player';
  return AI_CONTROLLER.test(attacker.name) ? 'ai' : 'unknown';
}

export function normalizeName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

function extractIds(segment: string | undefined): {
  eosId: string | null;
  steamId64: string | null;
} {
  if (!segment) return { eosId: null, steamId64: null };
  const ids = COMBAT_IDS.exec(segment);
  if (!ids?.groups) return { eosId: null, steamId64: null };
  return {
    eosId: ids.groups.eos ? ids.groups.eos.toLowerCase() : null,
    steamId64: ids.groups.steam ?? null,
  };
}

function buildIdentity(name: string, idSegment: string | undefined): CombatIdentity {
  const { eosId, steamId64 } = extractIds(idSegment);
  return { eosId, steamId64, name: name.trim() };
}

/**
 * The attacker named by a log line: `null` for `nullptr` and similar with no ids, otherwise the
 * name with whatever ids the id segment carries.
 */
export function resolveAttacker(
  rawName: string,
  idSegment: string | undefined,
): CombatIdentity | null {
  const trimmed = rawName.trim();
  const lowered = trimmed.toLowerCase();
  const { eosId, steamId64 } = extractIds(idSegment);
  if (!eosId && !steamId64 && (NON_HUMAN_ACTOR.has(lowered) || lowered.startsWith('nullptr'))) {
    return null;
  }
  return { eosId, steamId64, name: trimmed };
}

function isSuicide(attacker: CombatIdentity | null, victim: CombatIdentity): boolean {
  if (!attacker) return false;
  if (attacker.eosId && victim.eosId) return attacker.eosId === victim.eosId;
  if (attacker.steamId64 && victim.steamId64) return attacker.steamId64 === victim.steamId64;
  return normalizeName(attacker.name) === normalizeName(victim.name);
}

function parseDamageLike(kind: CombatKind, regex: RegExp, parsed: LogLine): ParsedCombat | null {
  const match = regex.exec(parsed.message);
  if (!match?.groups) return null;
  const victim = buildIdentity(match.groups.victim ?? '', undefined);
  const attacker = resolveAttacker(match.groups.attacker ?? '', match.groups.ids);
  const damageValue = Number(match.groups.damage);
  return {
    kind,
    ts: parsed.ts.toISOString(),
    tick: parsed.tick,
    attacker,
    victim,
    weapon: match.groups.weapon ?? null,
    damage: Number.isFinite(damageValue) ? damageValue : null,
    isSuicide: isSuicide(attacker, victim),
    attackerVehicle: null,
  };
}

export function parseCombatDamage(parsed: LogLine): ParsedCombat | null {
  if (parsed.category !== COMBAT_DAMAGE_CATEGORY) return null;
  return parseDamageLike('combat_damage', DAMAGE, parsed);
}

export function parseCombatWound(parsed: LogLine): ParsedCombat | null {
  if (parsed.category !== COMBAT_TRACE_CATEGORY) return null;
  return parseDamageLike('combat_wound', WOUND, parsed);
}

export function parseCombatDeath(parsed: LogLine): ParsedCombat | null {
  if (parsed.category !== COMBAT_TRACE_CATEGORY) return null;
  return parseDamageLike('combat_death', DEATH, parsed);
}

export function parseCombatRevive(parsed: LogLine): ParsedCombat | null {
  if (parsed.category !== COMBAT_DAMAGE_CATEGORY) return null;
  const match = REVIVE.exec(parsed.message);
  if (!match?.groups) return null;
  const medic = buildIdentity(match.groups.medic ?? '', match.groups.medicIds);
  const revived = buildIdentity(match.groups.revived ?? '', match.groups.revivedIds);
  return {
    kind: 'combat_revive',
    ts: parsed.ts.toISOString(),
    tick: parsed.tick,
    attacker: medic,
    victim: revived,
    weapon: null,
    damage: null,
    isSuicide: false,
    attackerVehicle: null,
  };
}

export function parseCombat(parsed: LogLine): ParsedCombat | null {
  if (parsed.category === COMBAT_TRACE_CATEGORY) {
    return parseCombatWound(parsed) ?? parseCombatDeath(parsed);
  }
  if (parsed.category === COMBAT_DAMAGE_CATEGORY) {
    return parseCombatDamage(parsed) ?? parseCombatRevive(parsed);
  }
  return null;
}

/**
 * Reads an `OnPossess` / `OnUnPossess` line (in `LogSquadTrace`, or `LogSquad` as in the repository
 * fixtures).
 *
 * @param parsed - A line split by `parseLine`.
 * @returns The player and the vehicle pawn class they now occupy (`null` for a soldier pawn or an
 *   unpossess), or `null` when the line is not a possess line.
 */
export function parsePossess(parsed: LogLine): ParsedPossess | null {
  if (parsed.category !== COMBAT_DAMAGE_CATEGORY && parsed.category !== COMBAT_TRACE_CATEGORY) {
    return null;
  }
  const enter = POSSESS.exec(parsed.message);
  if (enter?.groups) {
    const pawn = enter.groups.pawn ?? '';
    const isSoldier = SOLDIER_PAWN.test(pawn);
    return {
      identity: buildIdentity(enter.groups.name ?? '', enter.groups.ids),
      vehicle: isSoldier || !pawn ? null : pawn,
    };
  }
  const leave = UNPOSSESS.exec(parsed.message);
  if (leave?.groups) {
    return { identity: buildIdentity(leave.groups.name ?? '', leave.groups.ids), vehicle: null };
  }
  return null;
}

export function identityKey(identity: CombatIdentity): string {
  if (identity.eosId) return `eos:${identity.eosId}`;
  if (identity.steamId64) return `steam:${identity.steamId64}`;
  return `name:${normalizeName(identity.name)}`;
}

export interface CombatRecordCommand extends ParsedCombat {
  serverId: string;
}

export interface VehicleRecordCommand extends ParsedVehicleEvent {
  serverId: string;
}

export interface RosterTeamMember {
  eos_id?: string | null;
  steam_id64?: string | null;
  name?: string | null;
  team_id?: number | null;
}

export interface TeamIndex {
  byEos: Map<string, number>;
  bySteam: Map<string, number>;
  byName: Map<string, number>;
}

export function buildTeamIndex(members: RosterTeamMember[]): TeamIndex {
  const index: TeamIndex = { byEos: new Map(), bySteam: new Map(), byName: new Map() };
  for (const member of members) {
    if (member.team_id === null || member.team_id === undefined) continue;
    if (member.eos_id) index.byEos.set(member.eos_id.toLowerCase(), member.team_id);
    if (member.steam_id64) index.bySteam.set(String(member.steam_id64), member.team_id);
    if (member.name) index.byName.set(normalizeName(member.name), member.team_id);
  }
  return index;
}

export function resolveTeam(identity: CombatIdentity | null, index: TeamIndex): number | null {
  if (!identity) return null;
  if (identity.eosId && index.byEos.has(identity.eosId)) {
    return index.byEos.get(identity.eosId) ?? null;
  }
  if (identity.steamId64 && index.bySteam.has(identity.steamId64)) {
    return index.bySteam.get(identity.steamId64) ?? null;
  }
  const normalized = normalizeName(identity.name);
  if (normalized && index.byName.has(normalized)) {
    return index.byName.get(normalized) ?? null;
  }
  return null;
}

export function detectTeamkill(command: ParsedCombat, index: TeamIndex): boolean {
  if (command.kind === 'combat_revive') return false;
  if (!command.attacker || command.isSuicide) return false;
  const attackerTeam = resolveTeam(command.attacker, index);
  const victimTeam = resolveTeam(command.victim, index);
  if (attackerTeam === null || victimTeam === null) return false;
  return attackerTeam === victimTeam;
}
