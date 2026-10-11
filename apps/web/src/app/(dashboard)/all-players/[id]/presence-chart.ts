export type DailyRange = 30 | 90 | 365;

export const DAILY_RANGES: DailyRange[] = [30, 90, 365];

export const DAILY_RANGE_LABELS: Record<DailyRange, string> = {
  30: '30 дней',
  90: '90 дней',
  365: '365 дней',
};

export interface DailyPresencePoint {
  day: string;
  online_seconds: number;
  boost_seconds: number;
  queue_seconds: number;
  seed_seconds: number;
}

interface DailyPresenceLive {
  online: boolean;
  since: string | null;
}

export interface DailyPresenceResponse {
  range: DailyRange;
  from: string;
  to: string;
  total_time_played_seconds: number;
  live: DailyPresenceLive;
  series: DailyPresencePoint[];
}

export interface DailyBar {
  day: string;
  online_seconds: number;
  boost_seconds: number;
  queue_seconds: number;
  seed_seconds: number;
  total_seconds: number;
}

const DAY_MS = 86_400_000;

export function enumerateDays(fromDay: string, toDay: string): string[] {
  const startMs = Date.parse(`${fromDay}T00:00:00.000Z`);
  const endMs = Date.parse(`${toDay}T00:00:00.000Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return [];
  const days: string[] = [];
  for (let ms = startMs; ms <= endMs; ms += DAY_MS) {
    days.push(new Date(ms).toISOString().slice(0, 10));
  }
  return days;
}

export function buildDailyBars(
  series: DailyPresencePoint[],
  fromDay: string,
  toDay: string,
): DailyBar[] {
  const byDay = new Map(series.map((point) => [point.day, point]));
  return enumerateDays(fromDay, toDay).map((day) => {
    const point = byDay.get(day);
    const online = point?.online_seconds ?? 0;
    const boost = point?.boost_seconds ?? 0;
    const queue = point?.queue_seconds ?? 0;
    const seed = point?.seed_seconds ?? 0;
    return {
      day,
      online_seconds: online,
      boost_seconds: boost,
      queue_seconds: queue,
      seed_seconds: seed,
      total_seconds: online + boost + queue + seed,
    };
  });
}

export function maxTotalSeconds(bars: DailyBar[]): number {
  return bars.reduce((max, bar) => (bar.total_seconds > max ? bar.total_seconds : max), 0);
}

export function niceHourMax(maxSeconds: number): number {
  const hours = maxSeconds / 3600;
  if (hours <= 1) return 1;
  if (hours <= 2) return 2;
  if (hours <= 5) return 5;
  if (hours <= 10) return 10;
  return Math.ceil(hours / 5) * 5;
}

/**
 * Whole-hour values for the chart's Y axis, evenly spaced from 0 to `hourMax`.
 * Labels and gridline positions come from the same values, so a tick reading
 * "3ч" sits at exactly three hours.
 *
 * @param hourMax Top of the axis in hours, as returned by {@link niceHourMax}.
 * @returns Ascending tick values in hours, starting at 0 and ending at `hourMax`.
 */
export function yTickHours(hourMax: number): number[] {
  const step = hourMax <= 5 ? 1 : Math.ceil(hourMax / 5);
  const ticks: number[] = [];
  for (let hour = 0; hour < hourMax; hour += step) ticks.push(hour);
  ticks.push(hourMax);
  return ticks;
}

export function liveElapsedLabel(sinceMs: number, nowMs: number): string {
  const elapsed = Math.max(0, nowMs - sinceMs);
  const totalSeconds = Math.floor(elapsed / 1000);
  if (totalSeconds < 60) return `уже ${totalSeconds}с`;
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  if (hours > 0) return `уже ${hours}ч ${minutes}м`;
  return `уже ${minutes}м`;
}
