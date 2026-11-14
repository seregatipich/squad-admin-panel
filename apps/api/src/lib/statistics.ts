import { MAX_WINDOW_DAYS } from './analytics-aggregates.js';
import { csvCell } from './csv.js';
import { UUID_RE } from './uuid.js';

const DAY_MS = 86_400_000;

/** Hour-of-day bucket keys, zero-padded so they sort lexically. */
export const HOUR_KEYS: string[] = Array.from({ length: 24 }, (_, hour) =>
  String(hour).padStart(2, '0'),
);

/** ISO weekday bucket keys — `1` is Monday, `7` is Sunday. */
export const WEEKDAY_KEYS: string[] = ['1', '2', '3', '4', '5', '6', '7'];

interface SeriesPoint {
  key: string;
  value: number;
}

/**
 * One plottable metric: a dense per-server breakdown, the stacked totals, and
 * the "Average / Maximum / Total" KPI triple the dashboard prints above each
 * chart. `kpi.total` is exactly the sum of every per-server point, so a stacked
 * bar chart and its KPI can never disagree.
 */
export interface StatisticsSeries {
  by_server: Array<{ server_id: string; points: SeriesPoint[] }>;
  totals: SeriesPoint[];
  kpi: { avg: number; max: number; total: number };
}

export interface StatisticsPayload {
  from: string;
  to: string;
  days: string[];
  servers: Array<{ server_id: string; display_name: string }>;
  population: {
    avg_online: StatisticsSeries;
    peak_online: StatisticsSeries;
    avg_queue: StatisticsSeries;
    by_hour: StatisticsSeries;
    by_weekday: StatisticsSeries;
  };
  matches: {
    by_day: StatisticsSeries;
    modes: Array<{ mode: string; matches: number }>;
    maps: Array<{ map: string; matches: number }>;
  };
  community: {
    new_players: StatisticsSeries;
    chat_messages: StatisticsSeries;
    teamkills: StatisticsSeries;
  };
  moderation: {
    punishments: StatisticsSeries;
    avg_admins: StatisticsSeries;
    peak_admins: StatisticsSeries;
  };
}

/**
 * Parses the `servers` CSV into a de-duplicated list of UUIDs. Malformed
 * entries are dropped rather than rejected, matching AN-1's "clamp silently"
 * contract for bad query input.
 */
export function parseServerFilter(raw: string | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  for (const entry of raw.split(',')) {
    const trimmed = entry.trim();
    if (UUID_RE.test(trimmed)) seen.add(trimmed);
  }
  return [...seen];
}

export function utcDayKey(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/**
 * Lists every UTC day touched by the window, inclusive of both bounds. The
 * result is the dense x-axis every daily series is projected onto, so a day
 * with no rollup row still gets a zero bar.
 */
export function dayKeysInWindow(from: Date, to: Date): string[] {
  const firstDay = Math.floor(from.getTime() / DAY_MS);
  const lastDay = Math.floor(to.getTime() / DAY_MS);
  if (lastDay < firstDay) return [];
  const span = Math.min(lastDay - firstDay, MAX_WINDOW_DAYS);
  return Array.from({ length: span + 1 }, (_, offset) =>
    utcDayKey(new Date((firstDay + offset) * DAY_MS)),
  );
}

/** Maps a `YYYY-MM-DD` UTC day onto its ISO weekday key (Monday `1` … Sunday `7`). */
export function weekdayKeyOf(day: string): string {
  const jsDay = new Date(`${day}T00:00:00.000Z`).getUTCDay();
  return String(((jsDay + 6) % 7) + 1);
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/**
 * Projects a metric onto the dense `keys` axis for each of `serverIds` and
 * derives the stacked totals and KPI triple from the same rounded per-server
 * values, so `sum(stacked bars) === kpi.total` holds exactly.
 *
 * @param keys Dense x-axis (days, hour-of-day or weekday buckets).
 * @param serverIds Servers to emit a series for, in display order.
 * @param valueAt Metric lookup; must return 0 for missing combinations.
 */
export function buildSeries(
  keys: string[],
  serverIds: string[],
  valueAt: (serverId: string, key: string) => number,
): StatisticsSeries {
  const byServer = serverIds.map((serverId) => ({
    server_id: serverId,
    points: keys.map((key) => ({ key, value: roundTo(valueAt(serverId, key), 1) })),
  }));

  const totals = keys.map((key, index) => ({
    key,
    value: roundTo(
      byServer.reduce((sum, entry) => sum + (entry.points[index]?.value ?? 0), 0),
      1,
    ),
  }));

  const total = roundTo(
    totals.reduce((sum, point) => sum + point.value, 0),
    1,
  );
  const max = totals.reduce((best, point) => Math.max(best, point.value), 0);
  const avg = keys.length > 0 ? roundTo(total / keys.length, 1) : 0;

  return { by_server: byServer, totals, kpi: { avg, max, total } };
}

/**
 * Renders the whole payload as RFC-4180 long-format CSV
 * (`section,metric,server_id,key,value`), the shape spreadsheets open without
 * any reshaping.
 */
export function toStatisticsCsv(payload: StatisticsPayload): string {
  const lines: string[] = ['section,metric,server_id,key,value'];
  const push = (section: string, metric: string, serverId: string, key: string, value: string) => {
    lines.push(
      [csvCell(section), csvCell(metric), csvCell(serverId), csvCell(key), csvCell(value)].join(
        ',',
      ),
    );
  };

  push('meta', 'from', '', '', payload.from);
  push('meta', 'to', '', '', payload.to);
  for (const server of payload.servers) {
    push('meta', 'server_name', server.server_id, '', server.display_name);
  }

  const sections: Array<[string, Array<[string, StatisticsSeries]>]> = [
    [
      'population',
      [
        ['avg_online', payload.population.avg_online],
        ['peak_online', payload.population.peak_online],
        ['avg_queue', payload.population.avg_queue],
        ['by_hour', payload.population.by_hour],
        ['by_weekday', payload.population.by_weekday],
      ],
    ],
    ['matches', [['by_day', payload.matches.by_day]]],
    [
      'community',
      [
        ['new_players', payload.community.new_players],
        ['chat_messages', payload.community.chat_messages],
        ['teamkills', payload.community.teamkills],
      ],
    ],
    [
      'moderation',
      [
        ['punishments', payload.moderation.punishments],
        ['avg_admins', payload.moderation.avg_admins],
        ['peak_admins', payload.moderation.peak_admins],
      ],
    ],
  ];

  for (const [section, series] of sections) {
    for (const [metric, value] of series) {
      for (const entry of value.by_server) {
        for (const point of entry.points) {
          push(section, metric, entry.server_id, point.key, String(point.value));
        }
      }
    }
  }

  for (const entry of payload.matches.modes)
    push('matches', 'mode', '', entry.mode, String(entry.matches));
  for (const entry of payload.matches.maps)
    push('matches', 'map', '', entry.map, String(entry.matches));

  for (const [, series] of sections) {
    for (const [metric, value] of series) {
      push('kpi', metric, '', 'avg', String(value.kpi.avg));
      push('kpi', metric, '', 'max', String(value.kpi.max));
      push('kpi', metric, '', 'total', String(value.kpi.total));
    }
  }

  return `${lines.join('\r\n')}\r\n`;
}
