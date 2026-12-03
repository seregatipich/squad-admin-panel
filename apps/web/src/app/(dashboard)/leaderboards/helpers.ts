import {
  LEADERBOARD_METRICS,
  LEADERBOARD_PERIODS,
  type LeaderboardMetric,
  type LeaderboardPeriod,
  type LeaderboardQuery,
  type SeasonDto,
} from '@/lib/data/stats';
import { GUID_RE, type ParamsLike } from '@/lib/list-filters';

export const DEFAULT_METRIC: LeaderboardMetric = 'kills';
export const DEFAULT_PERIOD: LeaderboardPeriod = 'week';

/** Filters of `GET /leaderboards`; each maps to one of its query keys. */
export interface LeaderboardFilters {
  metric: LeaderboardMetric;
  period: LeaderboardPeriod;
  /** `server_id`; empty: all servers. */
  server: string;
  /** `season_id` of `period=season`; empty: the active season. */
  season: string;
}

export const METRIC_LABELS: Readonly<Record<LeaderboardMetric, string>> = {
  kills: 'Убийства',
  deaths: 'Смерти',
  kd: 'У/С (не меньше 5 матчей за период)',
  damage: 'Нанесённый урон',
  revives: 'Подъёмы',
  vehicles_destroyed: 'Уничтожено техники',
  playtime: 'Время на серверах',
  points: 'Очки RNSquadJS',
  rating: 'Рейтинг RNSquadJS',
};

export const PERIOD_LABELS: Readonly<Record<LeaderboardPeriod, string>> = {
  day: 'День',
  week: 'Неделя',
  month: 'Месяц',
  season: 'Сезон',
  all: 'Всё время',
};

/** Column title of the value column. */
export const VALUE_HEADINGS: Readonly<Record<LeaderboardMetric, string>> = {
  kills: 'Убийств',
  deaths: 'Смертей',
  kd: 'У/С',
  damage: 'Урон',
  revives: 'Подъёмов',
  vehicles_destroyed: 'Техники',
  playtime: 'Время',
  points: 'Очки',
  rating: 'Рейтинг',
};

const isMetric = (value: string | null): value is LeaderboardMetric =>
  (LEADERBOARD_METRICS as readonly string[]).includes(value ?? '');
const isPeriod = (value: string | null): value is LeaderboardPeriod =>
  (LEADERBOARD_PERIODS as readonly string[]).includes(value ?? '');

export function defaultFilters(): LeaderboardFilters {
  return { metric: DEFAULT_METRIC, period: DEFAULT_PERIOD, server: '', season: '' };
}

/** Reads the filters from the URL; anything the API would refuse falls back to the default. */
export function parseFilters(params: ParamsLike): LeaderboardFilters {
  const metric = params.get('metric');
  const period = params.get('period');
  const server = params.get('server')?.trim() ?? '';
  const season = params.get('season')?.trim() ?? '';
  const resolvedPeriod = isPeriod(period) ? period : DEFAULT_PERIOD;
  return {
    metric: isMetric(metric) ? metric : DEFAULT_METRIC,
    period: resolvedPeriod,
    server: GUID_RE.test(server) ? server : '',
    season: resolvedPeriod === 'season' && /^[1-9]\d{0,15}$/.test(season) ? season : '',
  };
}

export function buildQueryString(filters: LeaderboardFilters): string {
  const params = new URLSearchParams();
  if (filters.metric !== DEFAULT_METRIC) params.set('metric', filters.metric);
  if (filters.period !== DEFAULT_PERIOD) params.set('period', filters.period);
  if (filters.server) params.set('server', filters.server);
  if (filters.period === 'season' && filters.season) params.set('season', filters.season);
  return params.toString();
}

/** `season_id` goes out only for the season period (the API refuses it elsewhere). */
export function leaderboardQuery(filters: LeaderboardFilters): LeaderboardQuery {
  return {
    period: filters.period,
    metric: filters.metric,
    serverId: filters.server || undefined,
    seasonId: filters.period === 'season' && filters.season ? Number(filters.season) : undefined,
  };
}

/** Value of a place in the unit of its metric. */
export function formatValue(metric: LeaderboardMetric, value: number): string {
  switch (metric) {
    case 'kd':
      return value.toFixed(2);
    case 'rating':
      return value.toFixed(1);
    case 'playtime': {
      const hours = Math.floor(value / 3600);
      const minutes = Math.floor((value % 3600) / 60);
      return hours > 0 ? `${hours} ч ${minutes} мин` : `${minutes} мин`;
    }
    case 'damage':
    case 'deaths':
    case 'kills':
    case 'points':
    case 'revives':
    case 'vehicles_destroyed':
      return Math.round(value).toLocaleString('ru-RU');
  }
}

export const SEASON_STATE_LABELS: Readonly<Record<SeasonDto['state'], string>> = {
  upcoming: 'не начался',
  active: 'идёт',
  closed: 'завершён',
};

export function seasonLabel(season: Pick<SeasonDto, 'name' | 'state'>): string {
  return `${season.name} (${SEASON_STATE_LABELS[season.state]})`;
}
