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

/** Longest reason of a local ban (`bans/service.rs:34`). */
export const REASON_MAX = 500;

/** Terms offered for a local ban; the value is `duration_minutes`, empty means permanent. */
export const DURATION_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: '', label: 'Навсегда' },
  { value: '1440', label: '1 день' },
  { value: '10080', label: '7 дней' },
  { value: '43200', label: '30 дней' },
];

/** Problem with an optional reason (`line()` in `moderation/service/mod.rs:33`), or null. */
export function validateReason(reason: string): string | null {
  const text = reason.trim();
  if (text === '') return null;
  if ([...text].length > REASON_MAX) return `Причина — не длиннее ${REASON_MAX} символов.`;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: mirrors the backend's control-character check
  if (/[\u0000-\u001f\u007f-\u009f]/.test(text))
    return 'Причина не должна содержать управляющих символов.';
  return null;
}
