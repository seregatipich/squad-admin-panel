/**
 * Hand-rolled standard 5-field cron matcher (`minute hour day-of-month month
 * day-of-week`), evaluated in UTC. No `cron-parser` dependency: this single
 * pure module is shared by the scheduled-task API validation
 * (`apps/api/src/routes/server-scheduled-tasks.ts`) and the scheduler worker
 * tick (`apps/workers/src/scheduler/scheduled-task-tick.ts`) so both agree on
 * identical semantics.
 *
 * Supported syntax per field: `*`, a single integer, a comma-separated list
 * of integers, and a step (`star-slash-n` or `start-slash-n`). Ranges (`a-b`) and
 * non-standard extensions (`L`, `W`, `#`) are deliberately NOT supported —
 * an expression using them is rejected by {@link parseCron5}.
 *
 * Day-of-month and day-of-week combine with the classic cron OR semantics:
 * when both fields are restricted (neither starts with `*`), an occurrence
 * matches if EITHER field matches. As in Vixie cron, a field that starts with
 * `*` (including a step such as `*` + `/2`) is not "restricted" for this
 * purpose: the two fields are then ANDed.
 */

export interface Cron5Expression {
  minute: readonly number[] | null;
  hour: readonly number[] | null;
  dayOfMonth: readonly number[] | null;
  month: readonly number[] | null;
  /** 0 = Sunday, per JS `Date#getUTCDay()`. */
  dayOfWeek: readonly number[] | null;
  /** True when the day-of-month field started with `*` (bare or stepped). */
  dayOfMonthStar: boolean;
  /** True when the day-of-week field started with `*` (bare or stepped). */
  dayOfWeekStar: boolean;
}

function parseField(raw: string, min: number, max: number): number[] | null {
  if (raw === '*') return null;

  const values = new Set<number>();
  for (const part of raw.split(',')) {
    const stepMatch = /^(\*|\d+)\/(\d+)$/.exec(part);
    if (stepMatch) {
      const startToken = stepMatch[1];
      const stepToken = stepMatch[2];
      const start = startToken === '*' ? min : Number(startToken);
      const step = Number(stepToken);
      if (step <= 0 || start < min || start > max) {
        throw new Error(`invalid cron field "${raw}": step out of range`);
      }
      for (let v = start; v <= max; v += step) values.add(v);
      continue;
    }
    if (!/^\d+$/.test(part)) {
      throw new Error(`invalid cron field "${raw}": unsupported syntax "${part}"`);
    }
    const value = Number(part);
    if (value < min || value > max) {
      throw new Error(`invalid cron field "${raw}": ${value} out of range [${min},${max}]`);
    }
    values.add(value);
  }
  return Array.from(values).sort((a, b) => a - b);
}

export function parseCron5(expression: string): Cron5Expression {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new Error(
      'cron expression must have exactly 5 fields: minute hour day-of-month month day-of-week',
    );
  }
  const [minuteRaw, hourRaw, domRaw, monthRaw, dowRaw] = fields as [
    string,
    string,
    string,
    string,
    string,
  ];
  return {
    minute: parseField(minuteRaw, 0, 59),
    hour: parseField(hourRaw, 0, 23),
    dayOfMonth: parseField(domRaw, 1, 31),
    month: parseField(monthRaw, 1, 12),
    dayOfWeek: parseField(dowRaw, 0, 6),
    dayOfMonthStar: domRaw.startsWith('*'),
    dayOfWeekStar: dowRaw.startsWith('*'),
  };
}

export function isValidCron5(expression: string): boolean {
  try {
    parseCron5(expression);
    return true;
  } catch {
    return false;
  }
}

/**
 * Day-level cap for {@link findLastCron5Occurrence}: how many calendar days, scanning backward
 * from `to`, it inspects before giving up. A day-level scan is cheap enough
 * to cover a multi-year gap, so quarterly/annual expressions are still found.
 */
const MAX_LOOKBACK_DAYS = 366 * 5;

function cron5DayMatches(expr: Cron5Expression, date: Date): boolean {
  const month = date.getUTCMonth() + 1;
  if (expr.month && !expr.month.includes(month)) return false;

  const { dayOfMonth: allowedDaysOfMonth, dayOfWeek: allowedDaysOfWeek } = expr;
  const dayOfMonthMatches = allowedDaysOfMonth?.includes(date.getUTCDate()) ?? true;
  const dayOfWeekMatches = allowedDaysOfWeek?.includes(date.getUTCDay()) ?? true;
  // Vixie cron: two restricted day fields match on either; a star-prefixed field forces AND.
  if (allowedDaysOfMonth && allowedDaysOfWeek && !expr.dayOfMonthStar && !expr.dayOfWeekStar)
    return dayOfMonthMatches || dayOfWeekMatches;
  return dayOfMonthMatches && dayOfWeekMatches;
}

/**
 * Finds the most recent occurrence of `expression` in `[from, to]` (inclusive, UTC), or `null`.
 * Used by the scheduler ticks' `resolveCronDueOccurrence`, which only needs the latest missed
 * occurrence to fire once and advance the cursor.
 *
 * Scans backward one calendar day at a time from `to`, testing only the date fields; on a
 * matching day every hour:minute is checked in descending order (clamped to `[from, to]`)
 * and the first hit is returned, so the cost does not depend on how far `from` trails `to`.
 */
export function findLastCron5Occurrence(expression: string, from: Date, to: Date): Date | null {
  if (from.getTime() > to.getTime()) return null;
  const parsed = parseCron5(expression);

  const fromFloor = new Date(from.getTime());
  fromFloor.setUTCSeconds(0, 0);
  const toFloor = new Date(to.getTime());
  toFloor.setUTCSeconds(0, 0);

  const minutes = parsed.minute ? [...parsed.minute].sort((a, b) => b - a) : null;
  const hours = parsed.hour ? [...parsed.hour].sort((a, b) => b - a) : null;

  const day = new Date(toFloor.getTime());
  day.setUTCHours(0, 0, 0, 0);
  const fromDay = new Date(fromFloor.getTime());
  fromDay.setUTCHours(0, 0, 0, 0);

  for (let i = 0; i < MAX_LOOKBACK_DAYS && day.getTime() >= fromDay.getTime(); i++) {
    if (cron5DayMatches(parsed, day)) {
      const candidateHours = hours ?? Array.from({ length: 24 }, (_, h) => 23 - h);
      for (const hour of candidateHours) {
        const candidateMinutes = minutes ?? Array.from({ length: 60 }, (_, m) => 59 - m);
        for (const minute of candidateMinutes) {
          const candidate = new Date(day.getTime());
          candidate.setUTCHours(hour, minute, 0, 0);
          if (candidate.getTime() < fromFloor.getTime()) continue;
          if (candidate.getTime() > toFloor.getTime()) continue;
          return candidate;
        }
      }
    }
    day.setUTCDate(day.getUTCDate() - 1);
  }
  return null;
}
