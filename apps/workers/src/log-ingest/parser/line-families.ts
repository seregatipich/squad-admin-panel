/**
 * "Lines seen versus lines matched" canary for the log line families whose rules were written without
 * a capture from our servers (#181, #193).
 *
 * A rule that stops matching after a game update fails silently: the parser returns `null`, the
 * vehicle tabs stay empty and nothing says whether nobody drove a vehicle or the rule is dead. The
 * canary counts, per family, the lines that look like the family and those the rule read, and reports a
 * window of them, so `matched / seen` near 1 is the healthy value and 0 means the format moved.
 *
 * The state is in memory: a restart of the ingestor (a worker restart, a re-attached tail) drops the
 * partial window, so a process that restarts more often than a family fills a window reports nothing.
 *
 * To keep a healthy server quiet, a window is reported when any line of it was not read, and otherwise
 * at most once per {@link HEALTHY_REPORT_INTERVAL_MS} per family (the first healthy window after a
 * start always is), which is the proof that the canary runs. The first healthy window after an unhealthy
 * one is reported at once and marked as a recovery, so a warning is never left standing for an hour.
 */
import type { LogLine } from './patterns.js';

/**
 * The line families watched; each name is the `family` of a {@link LineFamilyReport}. Every family is
 * judged on its own, so one that breaks alone is not hidden by a healthy neighbour.
 * - `possess`: `OnPossess()` / `OnUnPossess()` lines that are not seat lines (soldier possess, plain
 *   unpossess); read by any possess rule.
 * - `vehicle_seat_enter`: `Entered Vehicle` lines; read only by the rule that takes the hull from the
 *   `Asset Name` and the seat from `Seat Number`, so a line that only the pawn-class fallback reads, or
 *   one without a seat number, counts as unread.
 * - `vehicle_seat_exit`: `Exited Vehicle` lines, read under the same condition.
 * - `vehicle_health`: `TraceAndMessageClient()` health lines of a vehicle nobody sits in (the subject is
 *   the vehicle actor), and any health line the rule could not read. An empty vehicle is a healthy case,
 *   so it is never counted as unread.
 * - `vehicle_crewed_hit`: the hits on a crewed vehicle (the subject is the occupant's name). The health
 *   line is read only when it found the vehicle actor, which only the preceding `SQVehicle*::TakeDamage[`
 *   line names; a `TakeDamage` line that looks like one but that the rule did not read counts as unread
 *   too, so a moved `TakeDamage` line shows up whichever of the two lines the game changed.
 */
export type LineFamily =
  | 'possess'
  | 'vehicle_seat_enter'
  | 'vehicle_seat_exit'
  | 'vehicle_health'
  | 'vehicle_crewed_hit';

export interface LineFamilyReport {
  family: LineFamily;
  /** Lines of the window that looked like the family. */
  seen: number;
  /** Of those, the lines a parser rule read. */
  matched: number;
  /** Set on the first fully read window after a window with an unread line. */
  recovered?: true;
}

/** Records one line that looked like `family` and whether a rule read it. */
export type LineFamilyRecorder = (family: LineFamily, matched: boolean) => void;

/**
 * Lines per family between two reports. Seat lines are rare (a few per crewed vehicle), so their windows
 * are short enough to fill within a match, and 25 lines of a broken Enter or Exit rule are enough to
 * report; soldier possess and health lines are frequent.
 */
export const LINE_FAMILY_WINDOWS: Readonly<Record<LineFamily, number>> = {
  possess: 500,
  vehicle_seat_enter: 25,
  vehicle_seat_exit: 25,
  vehicle_health: 500,
  vehicle_crewed_hit: 50,
};

/** Minimum time between two reports of a family whose window was read in full. */
export const HEALTHY_REPORT_INTERVAL_MS = 60 * 60 * 1000;

/**
 * The call at the start of a possess line: `[DedicatedServer]OnPossess():`, optionally behind a class
 * prefix (`ASQPlayerController::`), or without `[DedicatedServer]` as in the repository fixtures. Anchored
 * so that a player name quoting a call in a wound or damage line does not make it a possess line.
 */
const POSSESS_CALL = /^(?:\[DedicatedServer\])?(?:\w+::)?On(?:Un)?Possess\(\):/;

/** `Entered Vehicle` right behind the closing parenthesis of the ids, where the game prints it. */
const ENTERED_VEHICLE_WORDS = /\(Online IDs:[^)]*\)\s*Entered Vehicle\b/;

/** `Exited Vehicle` at the same place. */
const EXITED_VEHICLE_WORDS = /\(Online IDs:[^)]*\)\s*Exited Vehicle\b/;

function isPossessCall(parsed: LogLine): boolean {
  if (parsed.category !== 'LogSquad' && parsed.category !== 'LogSquadTrace') return false;
  return POSSESS_CALL.test(parsed.message);
}

/**
 * True for an `OnPossess()` / `OnUnPossess()` line of the game log that is not a vehicle seat line,
 * whatever follows the call.
 */
export function looksLikePossessLine(parsed: LogLine): boolean {
  return (
    isPossessCall(parsed) && !looksLikeVehicleEnterLine(parsed) && !looksLikeVehicleExitLine(parsed)
  );
}

/** True for an `OnPossess()` / `OnUnPossess()` line that says `Entered Vehicle` behind the ids. */
export function looksLikeVehicleEnterLine(parsed: LogLine): boolean {
  return isPossessCall(parsed) && ENTERED_VEHICLE_WORDS.test(parsed.message);
}

/** True for an `OnPossess()` / `OnUnPossess()` line that says `Exited Vehicle` behind the ids. */
export function looksLikeVehicleExitLine(parsed: LogLine): boolean {
  return isPossessCall(parsed) && EXITED_VEHICLE_WORDS.test(parsed.message);
}

/** `[DedicatedServer]` behind which a vehicle class prefix (`ASQVehicleSeat::`, `ASQVehicle::`) is optional. */
const VEHICLE_HEALTH_LINE =
  /^\[DedicatedServer\](?:ASQVehicle\w*::)?TraceAndMessageClient\(\):.*damage taken by causer/;
const VEHICLE_SEAT_HIT_LINE =
  /^\[DedicatedServer\](?:ASQVehicle\w*::)?TraceAndMessageClient\(\): SQVehicle\w*::TakeDamage\[/;

/**
 * True for a vehicle health line behind any vehicle class prefix (`[DedicatedServer]`,
 * `[DedicatedServer]ASQVehicleSeat::`, `[DedicatedServer]ASQVehicle::`): `TraceAndMessageClient(): ...
 * damage taken by causer ...`. The health rule reads only the first two, so a re-prefixed line is seen
 * and unread. A line behind a prefix of another class (`ASQSoldier::`) is not counted, so the canary does
 * not warn about lines the rule was never meant to read; the price is that a change to a prefix outside
 * `ASQVehicle*::` goes unnoticed.
 */
export function looksLikeVehicleHealthLine(parsed: LogLine): boolean {
  return parsed.category === 'LogSquadTrace' && VEHICLE_HEALTH_LINE.test(parsed.message);
}

/**
 * True for a `TraceAndMessageClient(): SQVehicle...::TakeDamage[` line, under the same prefixes: the
 * line that names the vehicle actor of a hit on a crewed vehicle. The class name is matched loosely so
 * that a renamed class (`SQVehicleSeatX::`) still looks like it, which a rule reading `SQVehicleSeat::`
 * does not read.
 */
export function looksLikeVehicleSeatHitLine(parsed: LogLine): boolean {
  return parsed.category === 'LogSquadTrace' && VEHICLE_SEAT_HIT_LINE.test(parsed.message);
}

/** Counts lines per family and hands a report to `onWindow` each time a family has seen a full window. */
export class LineFamilyCanary {
  private readonly counts = new Map<LineFamily, { seen: number; matched: number }>();
  private readonly lastHealthyReportMs = new Map<LineFamily, number>();
  private readonly unhealthyFamilies = new Set<LineFamily>();

  constructor(
    private readonly onWindow: (report: LineFamilyReport) => void,
    private readonly windows: Readonly<Record<LineFamily, number>> = LINE_FAMILY_WINDOWS,
    private readonly now: () => number = Date.now,
  ) {}

  /** Records one line that looked like `family` and whether a rule read it. */
  record(family: LineFamily, matched: boolean): void {
    const count = this.counts.get(family) ?? { seen: 0, matched: 0 };
    count.seen += 1;
    if (matched) count.matched += 1;
    if (count.seen < this.windows[family]) {
      this.counts.set(family, count);
      return;
    }
    this.counts.delete(family);
    if (count.matched < count.seen) {
      this.unhealthyFamilies.add(family);
      this.onWindow({ family, seen: count.seen, matched: count.matched });
      return;
    }
    if (this.unhealthyFamilies.delete(family)) {
      this.lastHealthyReportMs.set(family, this.now());
      this.onWindow({ family, seen: count.seen, matched: count.matched, recovered: true });
      return;
    }
    if (!this.healthyReportDue(family)) return;
    this.onWindow({ family, seen: count.seen, matched: count.matched });
  }

  private healthyReportDue(family: LineFamily): boolean {
    const nowMs = this.now();
    const last = this.lastHealthyReportMs.get(family);
    if (last !== undefined && nowMs - last < HEALTHY_REPORT_INTERVAL_MS) return false;
    this.lastHealthyReportMs.set(family, nowMs);
    return true;
  }
}
