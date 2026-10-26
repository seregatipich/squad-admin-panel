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
 * start always is), which is the proof that the canary runs.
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

const POSSESS_CALLS = ['OnPossess()', 'OnUnPossess()'];

function isPossessCall(parsed: LogLine): boolean {
  if (parsed.category !== 'LogSquad' && parsed.category !== 'LogSquadTrace') return false;
  if (parsed.message.startsWith('ChatMessage')) return false;
  return POSSESS_CALLS.some((call) => parsed.message.includes(call));
}

/**
 * True for an `OnPossess()` / `OnUnPossess()` line of the game log that is not a vehicle seat line,
 * whatever follows the call. Chat is excluded because a player can type the call into a message.
 */
export function looksLikePossessLine(parsed: LogLine): boolean {
  return (
    isPossessCall(parsed) && !looksLikeVehicleEnterLine(parsed) && !looksLikeVehicleExitLine(parsed)
  );
}

/** True for an `OnPossess()` / `OnUnPossess()` line that says `Entered Vehicle`. */
export function looksLikeVehicleEnterLine(parsed: LogLine): boolean {
  return isPossessCall(parsed) && parsed.message.includes(' Entered Vehicle');
}

/** True for an `OnPossess()` / `OnUnPossess()` line that says `Exited Vehicle`. */
export function looksLikeVehicleExitLine(parsed: LogLine): boolean {
  return isPossessCall(parsed) && parsed.message.includes(' Exited Vehicle');
}

/**
 * True for a vehicle health line under the prefixes the health rule accepts (`[DedicatedServer]` and
 * `[DedicatedServer]ASQVehicleSeat::`): `TraceAndMessageClient(): ... damage taken by causer ...`. A
 * line under any other prefix is not counted, so the canary does not warn about lines the rule was never
 * meant to read; the price is that a change of the prefix itself goes unnoticed.
 */
export function looksLikeVehicleHealthLine(parsed: LogLine): boolean {
  return (
    parsed.category === 'LogSquadTrace' &&
    /^\[DedicatedServer\](?:ASQVehicleSeat::)?TraceAndMessageClient\(\):/.test(parsed.message) &&
    parsed.message.includes('damage taken by causer')
  );
}

/**
 * True for a `TraceAndMessageClient(): SQVehicle...::TakeDamage[` line, under the same prefixes: the
 * line that names the vehicle actor of a hit on a crewed vehicle. The class name is matched loosely so
 * that a renamed class (`SQVehicleSeatX::`) still looks like it, which a rule reading `SQVehicleSeat::`
 * does not read.
 */
export function looksLikeVehicleSeatHitLine(parsed: LogLine): boolean {
  return (
    parsed.category === 'LogSquadTrace' &&
    /^\[DedicatedServer\](?:ASQVehicleSeat::)?TraceAndMessageClient\(\): SQVehicle\w*::TakeDamage\[/.test(
      parsed.message,
    )
  );
}

/** Counts lines per family and hands a report to `onWindow` each time a family has seen a full window. */
export class LineFamilyCanary {
  private readonly counts = new Map<LineFamily, { seen: number; matched: number }>();
  private readonly lastHealthyReportMs = new Map<LineFamily, number>();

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
    if (count.matched === count.seen && !this.healthyReportDue(family)) return;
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
