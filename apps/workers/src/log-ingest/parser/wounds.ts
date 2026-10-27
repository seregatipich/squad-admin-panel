import { identityKey, isPawnCause, normalizeName, type ParsedCombat } from './combat.js';

/**
 * How long after a hit the victim's death is still attributed to it (about the 99th percentile of
 * observed wound-to-death gaps, #184). The backfill of old rows uses the same window
 * (`BLEED_OUT_WINDOW_SECONDS` in `@squad/db`).
 */
export const WOUND_ATTRIBUTION_WINDOW_MS = 300_000;

/** Victims remembered at once; the oldest is forgotten first. */
const DEFAULT_MAX_VICTIMS = 2048;

/** Attackers remembered per victim; the one that hit least recently is forgotten first. */
const DEFAULT_MAX_ATTACKERS_PER_VICTIM = 8;

interface WoundRecord {
  weapon: string;
  attackerVehicle: string | null;
  attackerPawn: string | null;
  atMs: number;
}

/** What is known about one victim: the last hit of each attacker, and when the victim was downed. */
interface VictimState {
  attackers: Map<string, WoundRecord>;
  /** Time of the last `Wound()` of the victim (any attacker, any cause), or `null` before the first. */
  downedAtMs: number | null;
}

/** What a death inherits from the wound that downed the victim. */
export interface ResolvedDeath {
  weapon: string;
  attackerVehicle: string | null;
  attackerPawn: string | null;
}

/**
 * Remembers, per victim and attacker, the last hit dealt with a real weapon so that the `Die()`
 * line that follows can be credited to that weapon and to the vehicle the attacker occupied at
 * that moment.
 *
 * The weapon that downed the victim wins over what hit the victim afterwards: once a `Wound()` of
 * the victim has been seen, `ActualDamage` lines for that victim within the window after it (a
 * pistol shot at a downed player) are not remembered. A later `Wound()` is, and a revive or a
 * death starts over.
 *
 * Squad writes the victim's own soldier pawn class after `caused by` on the `Die()` line of a
 * downed player (see {@link isPawnCause}); the weapon is only on the preceding `Wound()` or
 * `ActualDamage` line of the same attacker. The state lives in the ingestor, which sees every line
 * synchronously and in log order, rather than behind the combat batcher that sheds lines when it
 * is full. It is lost when the ingestor is re-created, in which case a death keeps its raw cause.
 *
 * Victims are keyed by display name, the only key a `Wound()` / `Die()` line carries for them.
 * Keeping one record per attacker means a hit by someone else in between does not hide the
 * killer's own weapon.
 */
export class WoundTracker {
  private readonly byVictim = new Map<string, VictimState>();

  constructor(
    private readonly windowMs: number = WOUND_ATTRIBUTION_WINDOW_MS,
    private readonly maxVictims: number = DEFAULT_MAX_VICTIMS,
    private readonly maxAttackersPerVictim: number = DEFAULT_MAX_ATTACKERS_PER_VICTIM,
  ) {}

  /**
   * Feeds one parsed combat line through the tracker, in log order.
   *
   * @param combat - A damage, wound, death or revive line.
   * @param attackerVehicle - The vehicle the attacker occupies right now, remembered with a hit.
   * @param attackerPawn - The non-vehicle pawn the attacker occupies right now, remembered with a hit.
   * @returns For a death caused by the victim's pawn: the weapon and vehicle of the last hit by
   *   the same attacker within the window; otherwise `null`.
   */
  observe(
    combat: ParsedCombat,
    attackerVehicle: string | null,
    attackerPawn: string | null = null,
  ): ResolvedDeath | null {
    const victimKey = normalizeName(combat.victim.name);

    if (combat.kind === 'combat_revive') {
      this.byVictim.delete(victimKey);
      return null;
    }

    if (combat.kind === 'combat_death') return this.resolveDeath(combat, victimKey);

    const { attacker, weapon } = combat;
    const realWeaponHit = attacker && weapon && !isPawnCause(weapon) ? { attacker, weapon } : null;
    if (combat.kind !== 'combat_wound' && !realWeaponHit) return null;

    const atMs = Date.parse(combat.ts);
    const state = this.stateOf(victimKey);
    if (combat.kind === 'combat_wound') state.downedAtMs = atMs;
    else if (this.isDowned(state, atMs)) return null;

    if (realWeaponHit) {
      this.remember(state, identityKey(realWeaponHit.attacker), {
        weapon: realWeaponHit.weapon,
        attackerVehicle,
        attackerPawn,
        atMs,
      });
    }
    return null;
  }

  /** Forgets every victim; call when a new world starts or the server exits. */
  clear(): void {
    this.byVictim.clear();
  }

  /** The state of a victim, moved to the newest position so the oldest victim is the one forgotten. */
  private stateOf(victimKey: string): VictimState {
    const state = this.byVictim.get(victimKey) ?? { attackers: new Map(), downedAtMs: null };
    this.byVictim.delete(victimKey);
    this.byVictim.set(victimKey, state);
    if (this.byVictim.size > this.maxVictims) {
      const oldest = this.byVictim.keys().next().value;
      if (oldest !== undefined) this.byVictim.delete(oldest);
    }
    return state;
  }

  private isDowned(state: VictimState, atMs: number): boolean {
    return (
      state.downedAtMs !== null &&
      atMs >= state.downedAtMs &&
      atMs - state.downedAtMs <= this.windowMs
    );
  }

  private remember(state: VictimState, attackerKey: string, record: WoundRecord): void {
    state.attackers.delete(attackerKey);
    state.attackers.set(attackerKey, record);
    if (state.attackers.size > this.maxAttackersPerVictim) {
      const leastRecent = state.attackers.keys().next().value;
      if (leastRecent !== undefined) state.attackers.delete(leastRecent);
    }
  }

  private resolveDeath(combat: ParsedCombat, victimKey: string): ResolvedDeath | null {
    const state = this.byVictim.get(victimKey);
    this.byVictim.delete(victimKey);
    if (!state || !combat.attacker || !isPawnCause(combat.weapon)) return null;
    const hit = state.attackers.get(identityKey(combat.attacker));
    if (!hit) return null;
    const atMs = Date.parse(combat.ts);
    if (atMs < hit.atMs || atMs - hit.atMs > this.windowMs) return null;
    return {
      weapon: hit.weapon,
      attackerVehicle: hit.attackerVehicle,
      attackerPawn: hit.attackerPawn,
    };
  }
}
