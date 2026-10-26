export interface DailyPresencePoint {
  day: string;
  online_seconds: number;
  boost_seconds: number;
  queue_seconds: number;
  seed_seconds: number;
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
