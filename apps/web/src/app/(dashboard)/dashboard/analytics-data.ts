import { ANALYTICS_WINDOW_PRESETS } from '@/lib/analytics-window';
import { formatDurationRu, formatHours } from '@/lib/format';

export interface DashboardAnalytics {
  server_id: string | null;
  from: string;
  to: string;
  summary: {
    total_matches: number;
    total_online_hours: number;
    unique_players: number;
    avg_match_duration_seconds: number | null;
  };
  peak_by_hour: Array<{ hour: number; peak_players: number }>;
  match_outcomes: {
    team1: number;
    team2: number;
    draw: number;
    unknown: number;
    total: number;
  };
  popular_maps: Array<{ map: string; matches: number }>;
  popular_layers: Array<{ layer: string; matches: number }>;
}

type OutcomeKey = 'team1' | 'team2' | 'draw' | 'unknown';

export const WINDOW_PRESETS = ANALYTICS_WINDOW_PRESETS;

const OUTCOME_LABELS: Record<OutcomeKey, string> = {
  team1: 'Команда 1',
  team2: 'Команда 2',
  draw: 'Ничья',
  unknown: 'Неизвестно',
};

export function formatHour(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`;
}

export function peakScale(peakByHour: Array<{ peak_players: number }>): number {
  return peakByHour.reduce((max, entry) => Math.max(max, entry.peak_players), 0) || 1;
}

/** How many popular maps and layers the dashboard overview asks for. */
export const ANALYTICS_OVERVIEW_LIMIT = 5;

/** How many popular maps and layers the analytics page asks for (the API cap). */
export const ANALYTICS_PAGE_LIMIT = 50;

/**
 * The hour with the most concurrent players, or `null` when every hour is zero.
 * Ties keep the earliest hour.
 */
export function findPeakHour(
  peakByHour: Array<{ hour: number; peak_players: number }>,
): { hour: number; peak_players: number } | null {
  let best: { hour: number; peak_players: number } | null = null;
  for (const entry of peakByHour) {
    if (entry.peak_players <= 0) continue;
    if (!best || entry.peak_players > best.peak_players) best = entry;
  }
  return best;
}

/** Whole days in `[from, to]`, at least 1, so a per-day average stays finite. */
export function windowDaySpan(fromIso: string | undefined, toIso: string | undefined): number {
  if (!fromIso || !toIso) return 1;
  const span = new Date(toIso).getTime() - new Date(fromIso).getTime();
  if (!Number.isFinite(span) || span <= 0) return 1;
  return Math.max(1, Math.round(span / 86_400_000));
}

/** Matches per day over the served window, one decimal. */
export function averageMatchesPerDay(totalMatches: number, windowDays: number): number {
  if (windowDays <= 0) return 0;
  return Math.round((totalMatches / windowDays) * 10) / 10;
}

/** Online hours per unique player, or `null` when nobody played. */
export function hoursPerPlayer(totalOnlineHours: number, uniquePlayers: number): number | null {
  if (uniquePlayers <= 0) return null;
  return Math.round((totalOnlineHours / uniquePlayers) * 10) / 10;
}

/** Share of `count` in `total`, one decimal. Zero when there is nothing to share. */
export function sharePercent(count: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((count / total) * 1000) / 10;
}

/** Share of matches that named a winning team. `null` when the window has no matches. */
export function decidedMatchPercent(outcomes: DashboardAnalytics['match_outcomes']): number | null {
  if (outcomes.total <= 0) return null;
  return sharePercent(outcomes.team1 + outcomes.team2, outcomes.total);
}

export interface AnalyticsHints {
  matchesPerDay: string;
  hoursPerPlayer: string;
  peakOnline: string;
  countedMatches: string;
  decidedMatches: string | null;
}

function decimalRu(value: number): string {
  return value.toLocaleString('ru-RU', { maximumFractionDigits: 1 });
}

/** Secondary lines under the four overview figures. */
export function analyticsHints(data: DashboardAnalytics): AnalyticsHints {
  const days = windowDaySpan(data.from, data.to);
  const perDay = averageMatchesPerDay(data.summary.total_matches, days);
  const perPlayer = hoursPerPlayer(data.summary.total_online_hours, data.summary.unique_players);
  const peak = findPeakHour(data.peak_by_hour);
  const decided = decidedMatchPercent(data.match_outcomes);
  return {
    matchesPerDay: `≈ ${decimalRu(perDay)} в день`,
    hoursPerPlayer:
      perPlayer == null ? 'Нет игроков за период' : `${formatHours(perPlayer)} на игрока`,
    peakOnline: peak
      ? `Пик: ${peak.peak_players.toLocaleString('ru-RU')} в ${formatHour(peak.hour)} UTC`
      : 'Пика за период нет',
    countedMatches: `Учтено матчей: ${data.summary.total_matches.toLocaleString('ru-RU')}`,
    decidedMatches: decided == null ? null : `С победителем: ${decimalRu(decided)}%`,
  };
}

export interface OutcomeSegment {
  key: OutcomeKey;
  label: string;
  count: number;
  percent: number;
}

export function outcomeSegments(outcomes: DashboardAnalytics['match_outcomes']): OutcomeSegment[] {
  const total = outcomes.total;
  const keys: OutcomeKey[] = ['team1', 'team2', 'draw', 'unknown'];
  return keys.map((key) => {
    const count = outcomes[key];
    return {
      key,
      label: OUTCOME_LABELS[key],
      count,
      percent: total > 0 ? Math.round((count / total) * 1000) / 10 : 0,
    };
  });
}

export { formatDurationRu, formatHours };
