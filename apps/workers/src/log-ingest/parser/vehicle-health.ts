/**
 * Vehicle destruction from the `TraceAndMessageClient()` health lines (#193).
 *
 * Squad prints no "vehicle destroyed" line. What a server does print for every hit on a vehicle
 * (public captures: squad-layer-manager `destruction.models.test.ts`, SquadTS `heli-crash-broadcast`,
 * `squad-logs` `vehicleDamaged.ts`; none is a capture from the owner's servers):
 *
 *   LogSquadTrace: [DedicatedServer]TraceAndMessageClient(): SQVehicleSeat::TakeDamage[PointDamage] <actor>_C_<n> for 960.000000 damage (type=...)
 *   LogSquadTrace: [DedicatedServer]TraceAndMessageClient(): <occupant>: 960.00 damage taken by causer <causer>_C_<n> instigator (Online Ids: <name>) EOS: <eos> steam: <steam> health remaining -130.00
 *   LogSquadTrace: [DedicatedServer]TraceAndMessageClient(): <actor>_C_<n>: 50.00 damage taken by causer ... health remaining -180.00
 *
 * The first subject of the health line is the vehicle actor when it is empty and the occupant's name
 * when crewed; for a crewed vehicle the actor comes from the `TakeDamage` line with the same damage a
 * moment earlier. A vehicle counts as destroyed when a hit takes its health from above zero to zero or
 * below. Wrecks keep taking damage, so a hit on a vehicle that was already at or below zero is ignored.
 */
import { type CombatIdentity, type ParsedVehicleEvent, resolveAttacker } from './combat.js';
import {
  type LineFamilyRecorder,
  looksLikeVehicleHealthLine,
  looksLikeVehicleSeatHitLine,
} from './line-families.js';
import type { LogLine } from './patterns.js';

const SEAT_HIT =
  /^\[DedicatedServer\](?:ASQVehicleSeat::)?TraceAndMessageClient\(\): SQVehicleSeat::TakeDamage\[[A-Za-z]+\] (?<actor>\S+) for (?<damage>[0-9.]+) damage/;

const HEALTH_LINE =
  /^\[DedicatedServer\](?:ASQVehicleSeat::)?TraceAndMessageClient\(\): (?<subject>.+?): (?<damage>[0-9.]+) damage taken by causer (?<causer>.+?) instigator \(Online Ids: (?<instigator>.*?)\)(?<ids>\s.*?)? health remaining (?<health>-?[0-9.]+)/;

/** A replicated blueprint actor name: `BP_<class>_C_<instance>`. */
const ACTOR = /^BP_[A-Za-z0-9_]+_C_\d+$/;

/** The seat hit and the health line of one hit are logged within the same tick; allow for a second. */
const SEAT_HIT_MAX_AGE_MS = 1000;

/** Damage values of the two lines come from different formats (`960.000000`, `960.00`). */
const DAMAGE_TOLERANCE = 0.01;

/** Vehicles tracked at once; the oldest is forgotten first. */
const MAX_TRACKED_VEHICLES = 2048;

interface SeatHit {
  actor: string;
  damage: number;
  atMs: number;
}

/** Seat hits kept for matching; one tick holds a handful at most. */
const MAX_SEAT_HITS = 32;

interface TrackedVehicle {
  health: number;
  lastPlayerAttacker: CombatIdentity | null;
}

/** `BP_UH60_TLF_PKM_C_2147480000` -> `BP_UH60_TLF_PKM`. */
function actorClass(actor: string): string {
  return actor.replace(/_C_\d+$/, '').replace(/_C$/, '');
}

/**
 * Turns the stream of vehicle hit lines of one server into `vehicle_destroyed` events.
 *
 * State is per ingestor: health per vehicle actor instance and the last player who hit it. When a
 * vehicle is first seen (a new tail attach loses the state) its health before the hit is taken as
 * `health remaining + damage`, which is also what keeps wrecks from being counted again.
 *
 * It reports to `onLine`, the line-family canary, which of the lines it was shown it could read:
 * - a health line whose subject is a vehicle actor (nobody sits in it) is `vehicle_health`, read;
 * - a health line whose subject is not an actor is a crewed vehicle (`vehicle_crewed_hit`), read only
 *   when a `TakeDamage` line gave the actor. Assumption, no capture of ours: a crewed hit always has
 *   that line within a second, so a crewed hit that does not resolve means a moved line, never a
 *   legitimate case; an empty vehicle is the legitimate no-occupant case and never counts as unread;
 * - a `SQVehicle*::TakeDamage[` line that the seat-hit rule did not read is `vehicle_crewed_hit`, unread;
 * - a `TakeDamage` line the rule read is `vehicle_crewed_hit` too, read only when a health line the rule
 *   reads follows within a second, whatever its subject (in a hit that reaches a turret and the hull the
 *   turret line is not consumed by the hull's health line, but shares its tick). A health line that was
 *   reworded or re-prefixed so that the rule cannot read it therefore leaves the line unread, which
 *   is how a crewed hit that destroys nothing stays visible;
 * - a health line the rule could not read at all is `vehicle_health`, unread.
 */
export class VehicleDestroyDetector {
  private seatHits: SeatHit[] = [];
  /** Log times of the read `TakeDamage` lines still waiting for a readable health line, oldest first. */
  private awaitingHealth: number[] = [];
  private readonly vehicles = new Map<string, TrackedVehicle>();

  constructor(private readonly onLine: LineFamilyRecorder | null = null) {}

  /**
   * Feeds one log line, in log order.
   *
   * @returns A `vehicle_destroyed` event when this line is the hit that took a vehicle's health to
   *   zero or below, otherwise `null`.
   */
  observe(parsed: LogLine): ParsedVehicleEvent | null {
    if (parsed.category !== 'LogSquadTrace') return null;
    const atMs = parsed.ts.getTime();
    this.settleExpiredHits(atMs);

    const seat = SEAT_HIT.exec(parsed.message);
    if (seat?.groups) {
      this.rememberSeatHit({
        actor: seat.groups.actor ?? '',
        damage: Number(seat.groups.damage),
        atMs,
      });
      this.awaitHealth(atMs);
      return null;
    }
    if (looksLikeVehicleSeatHitLine(parsed)) this.onLine?.('vehicle_crewed_hit', false);

    const hit = HEALTH_LINE.exec(parsed.message);
    const damage = Number(hit?.groups?.damage);
    const remaining = Number(hit?.groups?.health);
    if (!hit?.groups || !Number.isFinite(damage) || !Number.isFinite(remaining)) {
      if (looksLikeVehicleHealthLine(parsed)) this.onLine?.('vehicle_health', false);
      return null;
    }

    this.confirmAwaitingHits();
    const subject = hit.groups.subject ?? '';
    const actor = this.actorOf(subject, damage, atMs);
    if (ACTOR.test(subject)) this.onLine?.('vehicle_health', true);
    else this.onLine?.('vehicle_crewed_hit', actor !== null);
    if (!actor) return null;

    const attacker = playerInstigator(hit.groups.instigator ?? '', hit.groups.ids);
    const tracked = this.vehicles.get(actor);
    const healthBefore = tracked ? tracked.health : remaining + damage;
    const lastPlayerAttacker = attacker ?? tracked?.lastPlayerAttacker ?? null;
    this.track(actor, { health: remaining, lastPlayerAttacker });

    if (!(healthBefore > 0 && remaining <= 0)) return null;
    const causer = hit.groups.causer ?? '';
    return {
      kind: 'vehicle_destroyed',
      ts: parsed.ts.toISOString(),
      tick: parsed.tick,
      attacker: lastPlayerAttacker,
      victimVehicle: actorClass(actor),
      attackerVehicle: null,
      attackerPawn: null,
      weapon: ACTOR.test(causer) ? actorClass(causer) : null,
      damage,
    };
  }

  /** Forgets every vehicle; call when a new world starts or the server exits. */
  clear(): void {
    this.vehicles.clear();
    this.seatHits = [];
    this.awaitingHealth = [];
  }

  /** Counts a read `TakeDamage` line as seen; it is judged when a health line follows or a second passes. */
  private awaitHealth(atMs: number): void {
    this.awaitingHealth.push(atMs);
    if (this.awaitingHealth.length > MAX_SEAT_HITS) {
      this.awaitingHealth.shift();
      this.onLine?.('vehicle_crewed_hit', false);
    }
  }

  /** A readable health line followed the waiting `TakeDamage` lines: they were read, whichever hit it was. */
  private confirmAwaitingHits(): void {
    const waiting = this.awaitingHealth.length;
    this.awaitingHealth = [];
    for (let line = 0; line < waiting; line += 1) this.onLine?.('vehicle_crewed_hit', true);
  }

  /** `TakeDamage` lines older than a second (or from the future of this line) never got a readable health line. */
  private settleExpiredHits(atMs: number): void {
    while (this.awaitingHealth.length > 0) {
      const waitingSinceMs = this.awaitingHealth[0] ?? atMs;
      if (atMs >= waitingSinceMs && atMs - waitingSinceMs <= SEAT_HIT_MAX_AGE_MS) return;
      this.awaitingHealth.shift();
      this.onLine?.('vehicle_crewed_hit', false);
    }
  }

  private actorOf(subject: string, damage: number, atMs: number): string | null {
    if (ACTOR.test(subject)) return subject;
    const index = this.seatHits.findLastIndex(
      (hit) =>
        ACTOR.test(hit.actor) &&
        atMs >= hit.atMs &&
        atMs - hit.atMs <= SEAT_HIT_MAX_AGE_MS &&
        Math.abs(hit.damage - damage) <= DAMAGE_TOLERANCE,
    );
    if (index < 0) return null;
    return this.seatHits.splice(index, 1)[0]?.actor ?? null;
  }

  /**
   * One hit can touch several seats of a vehicle (a turret and the hull, each with its own damage)
   * before the health line of the hull follows, so every recent seat hit is kept and the health line
   * picks the one with its damage.
   */
  private rememberSeatHit(hit: SeatHit): void {
    this.seatHits = this.seatHits.filter(
      (kept) => hit.atMs - kept.atMs <= SEAT_HIT_MAX_AGE_MS && hit.atMs >= kept.atMs,
    );
    this.seatHits.push(hit);
    if (this.seatHits.length > MAX_SEAT_HITS) this.seatHits.shift();
  }

  private track(actor: string, state: TrackedVehicle): void {
    this.vehicles.delete(actor);
    this.vehicles.set(actor, state);
    if (this.vehicles.size > MAX_TRACKED_VEHICLES) {
      const oldest = this.vehicles.keys().next().value;
      if (oldest !== undefined) this.vehicles.delete(oldest);
    }
  }
}

/** The instigator as a player; `null` for fire, collisions and other hits without a player id. */
function playerInstigator(name: string, idSegment: string | undefined): CombatIdentity | null {
  const identity = resolveAttacker(name, idSegment);
  if (!identity || (!identity.eosId && !identity.steamId64)) return null;
  return identity;
}
