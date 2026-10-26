/**
 * "Lines seen versus lines matched" canary for the log line families whose rules were written without
 * a capture from our servers (#181, #193).
 *
 * A rule that stops matching after a game update fails silently: the parser returns `null`, the
 * vehicle tabs stay empty and nothing says whether nobody drove a vehicle or the rule is dead. The
 * canary counts, per family, the lines that look like the family and those a rule read, and reports
 * both every {@link LineFamilyCanary} window, so `matched / seen` near 1 is the healthy value and 0
 * means the format moved.
 */
import type { LogLine } from './patterns.js';

/** The line families watched; each name is the `family` of a {@link LineFamilyReport}. */
export type LineFamily = 'possess' | 'vehicle_health';

export interface LineFamilyReport {
  family: LineFamily;
  /** Lines of the window that looked like the family. */
  seen: number;
  /** Of those, the lines a parser rule read. */
  matched: number;
}

/** Lines per family between two reports: frequent enough to notice a dead rule within a match. */
export const LINE_FAMILY_WINDOW = 500;

/**
 * True for an `OnPossess()` / `OnUnPossess()` line of the game log, whatever follows the call.
 * Chat is excluded because a player can type the call into a message.
 */
export function looksLikePossessLine(parsed: LogLine): boolean {
  if (parsed.category !== 'LogSquad' && parsed.category !== 'LogSquadTrace') return false;
  if (parsed.message.startsWith('ChatMessage')) return false;
  return parsed.message.includes('OnPossess()') || parsed.message.includes('OnUnPossess()');
}

/** True for a vehicle health line (`TraceAndMessageClient(): ... damage taken by causer ...`). */
export function looksLikeVehicleHealthLine(parsed: LogLine): boolean {
  return (
    parsed.category === 'LogSquadTrace' &&
    parsed.message.includes('TraceAndMessageClient()') &&
    parsed.message.includes('damage taken by causer')
  );
}

/** Counts lines per family and hands a report to `onWindow` each time a family has seen a full window. */
export class LineFamilyCanary {
  private readonly counts = new Map<LineFamily, { seen: number; matched: number }>();

  constructor(
    private readonly onWindow: (report: LineFamilyReport) => void,
    private readonly windowSize: number = LINE_FAMILY_WINDOW,
  ) {}

  /** Records one line that looked like `family` and whether a rule read it. */
  record(family: LineFamily, matched: boolean): void {
    const count = this.counts.get(family) ?? { seen: 0, matched: 0 };
    count.seen += 1;
    if (matched) count.matched += 1;
    if (count.seen < this.windowSize) {
      this.counts.set(family, count);
      return;
    }
    this.counts.delete(family);
    this.onWindow({ family, seen: count.seen, matched: count.matched });
  }
}
