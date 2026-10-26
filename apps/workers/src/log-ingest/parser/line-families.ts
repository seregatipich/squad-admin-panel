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
 * The line families watched; each name is the `family` of a {@link LineFamilyReport}.
 * - `possess`: `OnPossess()` / `OnUnPossess()` lines that are not vehicle seat lines (soldier possess,
 *   plain unpossess); read by any possess rule.
 * - `vehicle_seat`: `Entered Vehicle` / `Exited Vehicle` lines; read only by the rules that take the hull
 *   from the `Asset Name`, so a line that only the pawn-class fallback reads counts as unread.
 * - `vehicle_health`: `TraceAndMessageClient()` vehicle health lines.
 */
export type LineFamily = 'possess' | 'vehicle_seat' | 'vehicle_health';

export interface LineFamilyReport {
  family: LineFamily;
  /** Lines of the window that looked like the family. */
  seen: number;
  /** Of those, the lines a parser rule read. */
  matched: number;
}

/**
 * Lines per family between two reports. Seat lines are rare (a few per crewed vehicle), so their window
 * is short enough to fill within a match; soldier possess and health lines are frequent.
 */
export const LINE_FAMILY_WINDOWS: Readonly<Record<LineFamily, number>> = {
  possess: 500,
  vehicle_seat: 50,
  vehicle_health: 500,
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
  return isPossessCall(parsed) && !looksLikeVehicleSeatLine(parsed);
}

/** True for an `OnPossess()` / `OnUnPossess()` line that says `Entered Vehicle` or `Exited Vehicle`. */
export function looksLikeVehicleSeatLine(parsed: LogLine): boolean {
  return (
    isPossessCall(parsed) &&
    (parsed.message.includes(' Entered Vehicle') || parsed.message.includes(' Exited Vehicle'))
  );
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
