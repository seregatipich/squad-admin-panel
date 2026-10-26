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
  atMs: number;
}

/** What a death inherits from the wound that downed the victim. */
export interface ResolvedDeath {
  weapon: string;
  attackerVehicle: string | null;
}

/**
 * Remembers, per victim and attacker, the last hit dealt with a real weapon so that the `Die()`
 * line that follows can be credited to that weapon and to the vehicle the attacker occupied at
 * that moment.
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
  private readonly byVictim = new Map<string, Map<string, WoundRecord>>();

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
   * @returns For a death caused by the victim's pawn: the weapon and vehicle of the last hit by
   *   the same attacker within the window; otherwise `null`.
   */
  observe(combat: ParsedCombat, attackerVehicle: string | null): ResolvedDeath | null {
    const victimKey = normalizeName(combat.victim.name);

    if (combat.kind === 'combat_revive') {
      this.byVictim.delete(victimKey);
      return null;
    }

    if (combat.kind === 'combat_death') return this.resolveDeath(combat, victimKey);

    if (combat.attacker && combat.weapon && !isPawnCause(combat.weapon)) {
      this.remember(victimKey, identityKey(combat.attacker), {
        weapon: combat.weapon,
        attackerVehicle,
        atMs: Date.parse(combat.ts),
      });
    }
    return null;
  }

  /** Forgets every victim; call when a new world starts or the server exits. */
  clear(): void {
    this.byVictim.clear();
  }

  private remember(victimKey: string, attackerKey: string, record: WoundRecord): void {
    const attackers = this.byVictim.get(victimKey) ?? new Map<string, WoundRecord>();
    attackers.delete(attackerKey);
    attackers.set(attackerKey, record);
    if (attackers.size > this.maxAttackersPerVictim) {
      const leastRecent = attackers.keys().next().value;
      if (leastRecent !== undefined) attackers.delete(leastRecent);
    }
    this.byVictim.delete(victimKey);
    this.byVictim.set(victimKey, attackers);
    if (this.byVictim.size > this.maxVictims) {
      const oldest = this.byVictim.keys().next().value;
      if (oldest !== undefined) this.byVictim.delete(oldest);
    }
  }

  private resolveDeath(combat: ParsedCombat, victimKey: string): ResolvedDeath | null {
    const attackers = this.byVictim.get(victimKey);
    this.byVictim.delete(victimKey);
    if (!attackers || !combat.attacker || !isPawnCause(combat.weapon)) return null;
    const hit = attackers.get(identityKey(combat.attacker));
    if (!hit) return null;
    const atMs = Date.parse(combat.ts);
    if (atMs < hit.atMs || atMs - hit.atMs > this.windowMs) return null;
    return { weapon: hit.weapon, attackerVehicle: hit.attackerVehicle };
  }
}
