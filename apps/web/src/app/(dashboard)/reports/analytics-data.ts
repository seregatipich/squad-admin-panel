/**
 * Types and pure helpers for the REPORT-5 (#115) reports analytics panel.
 * Mirrors apps/web/src/app/(dashboard)/dashboard/vote-analytics-data.ts.
 */
import {
  ANALYTICS_WINDOW_PRESETS,
  analyticsWindowRange,
  buildAnalyticsWindowQuery,
  formatTrendDay,
  maxOrOne,
} from '@/lib/analytics-window';

export type { ReportAnalytics } from '@squad/shared-types';

export const REPORTS_WINDOW_PRESETS = ANALYTICS_WINDOW_PRESETS;
export const reportsWindowRange = analyticsWindowRange;
export const buildReportsAnalyticsQuery = buildAnalyticsWindowQuery;
export { formatTrendDay };

/** Formats a duration in seconds as Russian "2 ч 15 м" / "45 с" / "3 м". Null/negative renders "—". */
export function formatDurationRu(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '—';
  const totalSeconds = Math.round(seconds);
  if (totalSeconds < 60) return `${totalSeconds} с`;

  const totalMinutes = Math.round(totalSeconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes} м`;
  if (minutes === 0) return `${hours} ч`;
  return `${hours} ч ${minutes} м`;
}

/** Accuracy (0..1 share) formatted as a Russian percent, e.g. "62,5%". */
export function formatAccuracy(accuracy: number): string {
  const percent = Math.round(accuracy * 1000) / 10;
  return `${String(percent).replace('.', ',')}%`;
}

export function trendScale(trend: Array<{ count: number }>): number {
  return maxOrOne(trend.map((entry) => entry.count));
}
