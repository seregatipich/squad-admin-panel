import type { ExternalBansQuery } from '@/lib/data/external-bans';
import type { ParamsLike } from '@/lib/list-filters';

export const PAGE_LIMIT = 50;

/** Longest player search worth sending (nickname, id, SteamID64 or EOS ID). */
export const PLAYER_QUERY_MAX_LENGTH = 128;

export type StatusFilter = 'all' | 'active' | 'inactive';

export const STATUS_OPTIONS: ReadonlyArray<{ value: StatusFilter; label: string }> = [
  { value: 'all', label: 'Любые' },
  { value: 'active', label: 'Действующие' },
  { value: 'inactive', label: 'Снятые и истёкшие' },
];

/** Filters of `GET /external-bans`; each maps to one of its query keys. */
export interface ExternalBanFilters {
  /** `source_id`; empty: every source. */
  source: string;
  status: StatusFilter;
  /** Resolved to `player_id` (`players.id`) by `usePlayerId`. */
  playerQuery: string;
}

export function defaultFilters(): ExternalBanFilters {
  return { source: '', status: 'all', playerQuery: '' };
}

/** Reads the filters from the URL; a source the API would refuse (not an integer) is dropped. */
export function parseFilters(params: ParamsLike): ExternalBanFilters {
  const source = params.get('source')?.trim() ?? '';
  const status = params.get('status');
  return {
    source: /^[1-9]\d{0,15}$/.test(source) ? source : '',
    status: status === 'active' || status === 'inactive' ? status : 'all',
    playerQuery: (params.get('q')?.trim() ?? '').slice(0, PLAYER_QUERY_MAX_LENGTH),
  };
}

export function buildQueryString(filters: ExternalBanFilters): string {
  const params = new URLSearchParams();
  if (filters.source) params.set('source', filters.source);
  if (filters.status !== 'all') params.set('status', filters.status);
  if (filters.playerQuery) params.set('q', filters.playerQuery);
  return params.toString();
}

export function hasActiveFilters(filters: ExternalBanFilters): boolean {
  return filters.source !== '' || filters.status !== 'all' || filters.playerQuery !== '';
}

export interface ExternalBansQueryOptions {
  cursor?: string | null;
  limit?: number;
  /** `players.id`, resolved from `playerQuery`. */
  playerId?: number;
}

/** `GET /external-bans` query from the filters. */
export function externalBansQuery(
  filters: ExternalBanFilters,
  options: ExternalBansQueryOptions = {},
): ExternalBansQuery {
  return {
    sourceId: filters.source ? Number(filters.source) : undefined,
    playerId: options.playerId,
    active: filters.status === 'all' ? undefined : filters.status === 'active',
    cursor: options.cursor ?? null,
    limit: options.limit ?? PAGE_LIMIT,
  };
}
