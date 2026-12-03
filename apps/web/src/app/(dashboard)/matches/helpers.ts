import type { MatchDto, MatchesQuery } from '@/lib/data/matches';
import { type CommonDatePreset, resolveDateRange } from '@/lib/date-range';
import { GUID_RE, type ParamsLike } from '@/lib/list-filters';

export const PAGE_LIMIT = 50;

/** Longest player search worth sending (nickname, id, SteamID64 or EOS ID). */
export const PLAYER_QUERY_MAX_LENGTH = 128;

/**
 * Periods of the list. Without `from` the backend lists the last 24 hours and refuses windows
 * over 366 days, so there is no «Всё время»; «24 часа» is the default (no parameters).
 */
export type MatchDatePreset = Exclude<CommonDatePreset, 'all'> | '24h';

export const MATCH_DATE_PRESETS: ReadonlyArray<{ value: MatchDatePreset; label: string }> = [
  { value: '24h', label: 'Последние 24 часа' },
  { value: 'today', label: 'Сегодня' },
  { value: 'yesterday', label: 'Вчера' },
  { value: 'week', label: 'Неделя' },
  { value: 'month', label: 'Месяц' },
  { value: '30days', label: '30 дней' },
  { value: 'custom', label: 'Произвольно' },
];

/** Filters of `GET /matches`; each maps to exactly one of its query keys. */
export interface MatchFilters {
  preset: MatchDatePreset;
  /** `YYYY-MM-DD`, only for `custom`. */
  from: string;
  to: string;
  /** `server_id`. */
  server: string;
  /** `layer` code. */
  layer: string;
  /** `player_id`: `players.id`, SteamID64 or EOS ID (resolved by `usePlayerId`). */
  playerQuery: string;
}

export function defaultFilters(): MatchFilters {
  return { preset: '24h', from: '', to: '', server: '', layer: '', playerQuery: '' };
}

/** Reads the filters from the URL; a server the API would refuse (not a UUID) is dropped. */
export function parseFilters(params: ParamsLike): MatchFilters {
  const preset = params.get('preset');
  const known = MATCH_DATE_PRESETS.find((entry) => entry.value === preset);
  const custom = known?.value === 'custom';
  const server = params.get('server')?.trim() ?? '';
  return {
    preset: known?.value ?? '24h',
    from: custom ? (params.get('from')?.trim() ?? '') : '',
    to: custom ? (params.get('to')?.trim() ?? '') : '',
    server: GUID_RE.test(server) ? server : '',
    layer: params.get('layer')?.trim() ?? '',
    playerQuery: (params.get('q')?.trim() ?? '').slice(0, PLAYER_QUERY_MAX_LENGTH),
  };
}

export function buildQueryString(filters: MatchFilters): string {
  const params = new URLSearchParams();
  if (filters.server) params.set('server', filters.server);
  if (filters.layer) params.set('layer', filters.layer);
  if (filters.playerQuery) params.set('q', filters.playerQuery);
  if (filters.preset !== '24h') params.set('preset', filters.preset);
  if (filters.preset === 'custom') {
    if (filters.from) params.set('from', filters.from);
    if (filters.to) params.set('to', filters.to);
  }
  return params.toString();
}

export function hasActiveFilters(filters: MatchFilters): boolean {
  return (
    filters.preset !== '24h' ||
    filters.server !== '' ||
    filters.layer !== '' ||
    filters.playerQuery !== ''
  );
}

export interface MatchesQueryOptions {
  now?: Date;
  cursor?: string | null;
  limit?: number;
  /** The reference `playerQuery` resolved to. */
  playerId?: string;
}

/** `GET /matches` query from the filters; «24 часа» sends no `from`/`to`. */
export function matchesQuery(
  filters: MatchFilters,
  options: MatchesQueryOptions = {},
): MatchesQuery {
  const range =
    filters.preset === '24h' ? {} : resolveDateRange(filters, options.now ?? new Date());
  return {
    from: range.dateFrom?.toISOString(),
    to: range.dateTo?.toISOString(),
    serverId: filters.server || undefined,
    layer: filters.layer || undefined,
    playerId: options.playerId,
    cursor: options.cursor ?? null,
    limit: options.limit ?? PAGE_LIMIT,
  };
}

/** Back-link target of the detail page: only an in-app `/matches` list is accepted. */
export function safeBackHref(value: string | string[] | null | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw || !/^\/matches(\?[^\s#]*)?$/.test(raw)) return '/matches';
  return raw;
}

export function matchHref(id: string, backHref = '/matches'): string {
  const base = `/matches/${encodeURIComponent(id)}`;
  return backHref === '/matches' ? base : `${base}?from=${encodeURIComponent(backHref)}`;
}

/** Length of a finished match in seconds; `null` while it runs or has no start. */
export function durationSeconds(match: Pick<MatchDto, 'started_at' | 'ended_at'>): number | null {
  if (!match.started_at || !match.ended_at) return null;
  const seconds = (Date.parse(match.ended_at) - Date.parse(match.started_at)) / 1000;
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return '—';
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (hours > 0) return `${hours}ч ${minutes}м`;
  if (minutes > 0) return `${minutes}м ${total % 60}с`;
  return `${total}с`;
}

/** The match is still on: it started and has not ended. */
export function isRunning(match: Pick<MatchDto, 'started_at' | 'ended_at'>): boolean {
  return match.started_at !== null && match.ended_at === null;
}

/** Winning team: the log-derived one, else the `RNSquadJS` result. */
export function winnerTeam(match: Pick<MatchDto, 'winner_team' | 'rns'>): number | null {
  return match.winner_team ?? match.rns?.winner_team ?? null;
}

export function winnerLabel(
  match: Pick<MatchDto, 'winner_team' | 'rns' | 'ended_at' | 'ended_normally'>,
): string {
  if (match.ended_at === null) return '—';
  const team = winnerTeam(match);
  if (team !== null) return `Команда ${team}`;
  return match.ended_normally === false ? '—' : 'Ничья';
}

const END_REASONS: Readonly<Record<string, string>> = {
  round_ended: 'Раунд завершён',
  server_stopped: 'Сервер остановлен',
  bridge_gap: 'Пропуск в потоке логов',
  new_game: 'Началась новая игра',
  timeout: 'Нет событий больше суток',
};

export function endReasonLabel(reason: string | null): string {
  if (reason === null) return '—';
  return END_REASONS[reason] ?? reason;
}

/** `Tickets: 120 : 0`; `null` when the backend sent none. */
export function formatTickets(tickets: readonly number[] | null | undefined): string | null {
  if (!tickets || tickets.length < 2) return null;
  return `${tickets[0]} : ${tickets[1]}`;
}

/** Layer code shown by its name when the layer list has it. */
export function layerLabel(code: string, names: ReadonlyMap<string, string>): string {
  return names.get(code) ?? code;
}
