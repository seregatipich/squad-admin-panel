/**
 * Pure co-presence math for comparing two players' online time: given the raw
 * `player_sessions` rows of two players over a shared window, how long were both
 * online at once and in how many separate intervals. No database access; the
 * route layer (`../routes/player-compare-online.ts`) queries and passes sessions in.
 */

/** A raw session row as read from `player_sessions` (only the fields the overlap math needs). */
export interface RawSession {
  connectedAt: Date;
  disconnectedAt: Date | null;
}

/** A half-open `[startMs, endMs)` time interval in epoch milliseconds. */
export interface ClosedInterval {
  startMs: number;
  endMs: number;
}

/** One interval of confirmed co-presence, in epoch milliseconds. */
interface ConcurrentInterval {
  fromMs: number;
  toMs: number;
}

export interface CoPresenceResult {
  /** Total seconds both players were online at the same time, summed across all concurrent intervals. */
  totalOverlapSeconds: number;
  /** The disjoint concurrent-presence intervals themselves, in chronological order. */
  concurrentIntervals: ConcurrentInterval[];
  /** Number of separate concurrent-presence intervals (`concurrentIntervals.length`). */
  concurrentCount: number;
}

/**
 * Converts raw sessions into closed `[startMs, endMs)` intervals clamped to the
 * reporting window. An open session (`disconnectedAt === null`) runs until
 * `nowMs`; zero-length or inverted intervals after clamping are dropped.
 */
export function clampSessions(
  sessions: readonly RawSession[],
  windowStartMs: number,
  windowEndMs: number,
  nowMs: number,
): ClosedInterval[] {
  const clamped: ClosedInterval[] = [];
  for (const session of sessions) {
    const rawStart = session.connectedAt.getTime();
    const rawEnd = session.disconnectedAt ? session.disconnectedAt.getTime() : nowMs;
    const startMs = Math.max(rawStart, windowStartMs);
    const endMs = Math.min(rawEnd, windowEndMs);
    if (endMs > startMs) clamped.push({ startMs, endMs });
  }
  return clamped;
}

/**
 * Merges overlapping and touching intervals (`next.startMs === prev.endMs`,
 * back-to-back sessions) into disjoint intervals sorted by start time.
 */
export function mergeIntervals(intervals: readonly ClosedInterval[]): ClosedInterval[] {
  if (intervals.length === 0) return [];
  const sorted = [...intervals].sort((a, b) => a.startMs - b.startMs);
  // biome-ignore lint/style/noNonNullAssertion: sorted is non-empty (checked above)
  const merged: ClosedInterval[] = [{ ...sorted[0]! }];
  for (let i = 1; i < sorted.length; i++) {
    // biome-ignore lint/style/noNonNullAssertion: i < sorted.length
    const current = sorted[i]!;
    // biome-ignore lint/style/noNonNullAssertion: merged always has at least one entry
    const last = merged[merged.length - 1]!;
    if (current.startMs <= last.endMs) {
      last.endMs = Math.max(last.endMs, current.endMs);
    } else {
      merged.push({ ...current });
    }
  }
  return merged;
}

/**
 * Computes the time both players were online simultaneously within
 * `[windowStartMs, windowEndMs)`. Each player's sessions are clamped to the
 * window (open sessions to `nowMs`), merged, then intersected. Touching
 * endpoints do not count as overlap; the server the sessions were on is ignored.
 */
export function computeCoPresence(
  sessionsA: readonly RawSession[],
  sessionsB: readonly RawSession[],
  windowStartMs: number,
  windowEndMs: number,
  nowMs: number,
): CoPresenceResult {
  const mergedA = mergeIntervals(clampSessions(sessionsA, windowStartMs, windowEndMs, nowMs));
  const mergedB = mergeIntervals(clampSessions(sessionsB, windowStartMs, windowEndMs, nowMs));

  const concurrentIntervals: ConcurrentInterval[] = [];
  let i = 0;
  let j = 0;
  while (i < mergedA.length && j < mergedB.length) {
    // biome-ignore lint/style/noNonNullAssertion: i < mergedA.length
    const a = mergedA[i]!;
    // biome-ignore lint/style/noNonNullAssertion: j < mergedB.length
    const b = mergedB[j]!;
    const fromMs = Math.max(a.startMs, b.startMs);
    const toMs = Math.min(a.endMs, b.endMs);
    if (fromMs < toMs) concurrentIntervals.push({ fromMs, toMs });
    if (a.endMs < b.endMs) i++;
    else j++;
  }

  const totalOverlapSeconds = concurrentIntervals.reduce(
    (sum, interval) => sum + Math.floor((interval.toMs - interval.fromMs) / 1000),
    0,
  );

  return {
    totalOverlapSeconds,
    concurrentIntervals,
    concurrentCount: concurrentIntervals.length,
  };
}
