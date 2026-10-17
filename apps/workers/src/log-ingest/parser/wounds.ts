import { identityKey, isPawnCause, normalizeName, type ParsedCombat } from './combat.js';

/** How long after a wound the victim's death is still attributed to it (about the 99th percentile of observed wound-to-death gaps, #184). */
const DEFAULT_WINDOW_MS = 300_000;

/** Victims remembered at once; the oldest is forgotten first. */
const DEFAULT_MAX_VICTIMS = 2048;

interface WoundRecord {
  attackerKey: string;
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
 * Remembers, per victim, the last wound dealt with a real weapon so that the `Die()` line that
 * follows can be credited to that weapon and to the vehicle the attacker occupied at wound time.
 *
 * Squad writes the victim's own soldier pawn class after `caused by` on the `Die()` line of a
 * downed player (see {@link isPawnCause}); the weapon is only on the preceding `Wound()` line.
 * The state lives in the ingestor, which sees every line synchronously and in log order, rather
 * than behind the combat batcher that sheds lines when it is full. It is lost when the ingestor is
 * re-created, in which case a death keeps its raw cause.
 *
 * Victims are keyed by display name, the only key a `Wound()` / `Die()` line carries for them.
 */
export class WoundTracker {
  private readonly byVictim = new Map<string, WoundRecord>();

  constructor(
    private readonly windowMs: number = DEFAULT_WINDOW_MS,
    private readonly maxVictims: number = DEFAULT_MAX_VICTIMS,
  ) {}

  /**
   * Feeds one parsed combat line through the tracker, in log order.
   *
   * @param combat - A wound, death or revive line.
   * @param attackerVehicle - The vehicle the attacker occupies right now, remembered with a wound.
   * @returns For a death caused by the victim's pawn: the weapon and vehicle of the wound by the
   *   same attacker within the window; otherwise `null`.
   */
  observe(combat: ParsedCombat, attackerVehicle: string | null): ResolvedDeath | null {
    const victimKey = normalizeName(combat.victim.name);
    const atMs = Date.parse(combat.ts);

    if (combat.kind === 'combat_revive') {
      this.byVictim.delete(victimKey);
      return null;
    }

    if (combat.kind === 'combat_wound') {
      if (combat.attacker && combat.weapon && !isPawnCause(combat.weapon)) {
        this.byVictim.delete(victimKey);
        this.byVictim.set(victimKey, {
          attackerKey: identityKey(combat.attacker),
          weapon: combat.weapon,
          attackerVehicle,
          atMs,
        });
        if (this.byVictim.size > this.maxVictims) {
          const oldest = this.byVictim.keys().next().value;
          if (oldest !== undefined) this.byVictim.delete(oldest);
        }
      }
      return null;
    }

    if (combat.kind !== 'combat_death') return null;
    const wound = this.byVictim.get(victimKey);
    this.byVictim.delete(victimKey);
    if (!wound || !combat.attacker || !isPawnCause(combat.weapon)) return null;
    if (wound.attackerKey !== identityKey(combat.attacker)) return null;
    if (atMs < wound.atMs || atMs - wound.atMs > this.windowMs) return null;
    return { weapon: wound.weapon, attackerVehicle: wound.attackerVehicle };
  }

  /** Forgets every victim; call when a new world starts or the server exits. */
  clear(): void {
    this.byVictim.clear();
  }
}
