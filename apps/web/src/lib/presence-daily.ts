import { isArrayOf, isFiniteNumber, isRecord } from '@/lib/json-guards';

/**
 * `GET /players/{id}/presence/daily?from&to` (`players/types.rs` `DailyPresence`): one row per
 * day **and server**, days are `Europe/Moscow` dates. The default window is the last 30 days and
 * the backend caps it at 366, so the charts send `from` for 30/90/365 days.
 */
export interface DailyPresence {
  day: string;
  server_id: string;
  play_minutes: number;
  seed_minutes: number;
  boost_minutes: number;
}

/** A day of the chart: the rows of all servers summed. */
export interface PresenceDayTotals {
  day: string;
  play_minutes: number;
  seed_minutes: number;
  boost_minutes: number;
}

const DAY_MS = 86_400_000;
/** `Europe/Moscow` has no DST: UTC+3 all year. */
const MOSCOW_OFFSET_MS = 3 * 3_600_000;

/** The `Europe/Moscow` date (`YYYY-MM-DD`) of an instant — the backend's day key. */
export function moscowDayKey(ms: number): string {
  return new Date(ms + MOSCOW_OFFSET_MS).toISOString().slice(0, 10);
}

/** `dayCount` Moscow day keys ending today, oldest first. */
export function moscowDayKeys(dayCount: number, now: number): string[] {
  return Array.from({ length: dayCount }, (_, index) =>
    moscowDayKey(now - (dayCount - 1 - index) * DAY_MS),
  );
}

/**
 * The request for the last `dayCount` Moscow days. `from` is the Moscow midnight of the first
 * day, so the path stays the same all day and the read cache keeps working.
 */
export function presenceDailyPath(playerId: string, dayCount: number, now: number): string {
  const [first] = moscowDayKeys(dayCount, now);
  const from = encodeURIComponent(`${first}T00:00:00+03:00`);
  return `/api/v1/players/${encodeURIComponent(playerId)}/presence/daily?from=${from}`;
}

function isDailyPresence(value: unknown): value is DailyPresence {
  return (
    isRecord(value) &&
    typeof value.day === 'string' &&
    typeof value.server_id === 'string' &&
    isFiniteNumber(value.play_minutes) &&
    isFiniteNumber(value.seed_minutes) &&
    isFiniteNumber(value.boost_minutes)
  );
}

/** The rows of a decoded body (a bare array), or `null` when its shape is wrong. */
export function parseDailyPresence(json: unknown): DailyPresence[] | null {
  return isArrayOf(json, isDailyPresence) ? json : null;
}

/** Every day of the last `dayCount`, servers summed, days without rows as zero. */
export function presenceDays(
  rows: readonly DailyPresence[],
  dayCount: number,
  now: number,
): PresenceDayTotals[] {
  const byDay = new Map<string, PresenceDayTotals>();
  for (const row of rows) {
    const day = byDay.get(row.day) ?? {
      day: row.day,
      play_minutes: 0,
      seed_minutes: 0,
      boost_minutes: 0,
    };
    day.play_minutes += row.play_minutes;
    day.seed_minutes += row.seed_minutes;
    day.boost_minutes += row.boost_minutes;
    byDay.set(row.day, day);
  }
  return moscowDayKeys(dayCount, now).map(
    (day) => byDay.get(day) ?? { day, play_minutes: 0, seed_minutes: 0, boost_minutes: 0 },
  );
}
