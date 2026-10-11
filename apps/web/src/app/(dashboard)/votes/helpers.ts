import { COMMON_DATE_PRESETS, type CommonDatePreset } from '@/lib/date-range';
import {
  GUID_RE,
  type ParamsLike,
  type PeriodFilters,
  parsePeriod,
  type ServerOption,
  setDateRangeParams,
  setPeriodParams,
  splitCsv,
} from '@/lib/list-filters';

export const PAGE_LIMIT = 50;

type OrderDir = 'asc' | 'desc';
export type VoteType = 'map_skip' | 'map_change' | 'admin';
export type VoteResult = 'passed' | 'failed' | 'cancelled';
export type ResultTone = 'passed' | 'failed' | 'cancelled' | 'pending';

export interface VoteListItem {
  id: string;
  server_id: string;
  server_name: string | null;
  server_slug: string | null;
  initiator_player_id: string | null;
  initiator_nickname: string | null;
  vote_type: string;
  map_current: string | null;
  map_next: string | null;
  map_target: string | null;
  votes_collected: number;
  votes_required: number;
  result: string | null;
  duration_seconds: number | null;
  started_at: string;
  ended_at: string | null;
  ballot_count: number;
}

export interface VoteBallot {
  player_id: string;
  nickname: string;
  choice: 'yes' | 'no';
  voted_at: string;
}

export interface VoteDetail extends VoteListItem {
  ballots: VoteBallot[];
}

export interface VoteListResponse {
  items: VoteListItem[];
  next_cursor: string | null;
  limit: number;
}

export interface VoteFilters extends PeriodFilters<CommonDatePreset> {
  servers: string[];
  voteType: '' | VoteType;
  result: '' | VoteResult;
  initiatorQuery: string;
  order: OrderDir;
}

export const VOTE_TYPE_OPTIONS: Array<{ value: VoteType; label: string }> = [
  { value: 'map_skip', label: 'Скип карты' },
  { value: 'map_change', label: 'Смена карты' },
  { value: 'admin', label: 'Админ' },
];

export const RESULT_OPTIONS: Array<{ value: VoteResult; label: string }> = [
  { value: 'passed', label: 'Принято' },
  { value: 'failed', label: 'Отклонено' },
  { value: 'cancelled', label: 'Отменено' },
];

const VOTE_TYPE_VALUES = new Set<VoteType>(['map_skip', 'map_change', 'admin']);
const RESULT_VALUES = new Set<VoteResult>(['passed', 'failed', 'cancelled']);

function isVoteType(value: string | null): value is VoteType {
  return value !== null && VOTE_TYPE_VALUES.has(value as VoteType);
}

function isResult(value: string | null): value is VoteResult {
  return value !== null && RESULT_VALUES.has(value as VoteResult);
}

export function defaultFilters(): VoteFilters {
  return {
    servers: [],
    voteType: '',
    result: '',
    initiatorQuery: '',
    preset: 'all',
    from: '',
    to: '',
    order: 'desc',
  };
}

/** API limit for `initiatorQuery` (apps/api/src/routes/votes.ts). */
export const INITIATOR_QUERY_MAX_LENGTH = 128;

export function parseFilters(params: ParamsLike): VoteFilters {
  return {
    servers: splitCsv(params.get('servers')).filter((id) => GUID_RE.test(id)),
    voteType: isVoteType(params.get('type')) ? (params.get('type') as VoteType) : '',
    result: isResult(params.get('result')) ? (params.get('result') as VoteResult) : '',
    initiatorQuery: (params.get('q')?.trim() ?? '').slice(0, INITIATOR_QUERY_MAX_LENGTH),
    ...parsePeriod(params, COMMON_DATE_PRESETS),
    order: params.get('order') === 'asc' ? 'asc' : 'desc',
  };
}

export function buildQueryString(filters: VoteFilters): string {
  const params = new URLSearchParams();
  if (filters.servers.length > 0) params.set('servers', filters.servers.join(','));
  if (filters.voteType) params.set('type', filters.voteType);
  if (filters.result) params.set('result', filters.result);
  if (filters.initiatorQuery) params.set('q', filters.initiatorQuery);
  setPeriodParams(params, filters);
  if (filters.order !== 'desc') params.set('order', filters.order);
  return params.toString();
}

function appendFilterParams(params: URLSearchParams, filters: VoteFilters, now: Date): void {
  for (const id of filters.servers) params.append('serverId', id);
  if (filters.voteType) params.set('voteType', filters.voteType);
  if (filters.result) params.set('result', filters.result);
  if (filters.initiatorQuery) params.set('initiatorQuery', filters.initiatorQuery);
  setDateRangeParams(params, filters, now);
}

export function buildListApiQuery(
  filters: VoteFilters,
  options: { now?: Date; cursor?: string | null; limit?: number } = {},
): string {
  const now = options.now ?? new Date();
  const params = new URLSearchParams();
  appendFilterParams(params, filters, now);
  params.set('order', filters.order);
  if (options.cursor) params.set('cursor', options.cursor);
  params.set('limit', String(options.limit ?? PAGE_LIMIT));
  return params.toString();
}

export function buildCountApiQuery(filters: VoteFilters, now: Date = new Date()): string {
  const params = new URLSearchParams();
  appendFilterParams(params, filters, now);
  return params.toString();
}

export function voteTypeLabel(voteType: string): string {
  const match = VOTE_TYPE_OPTIONS.find((entry) => entry.value === voteType);
  return match ? match.label : voteType;
}

export function resultTone(result: string | null): ResultTone {
  if (result === 'passed') return 'passed';
  if (result === 'failed') return 'failed';
  if (result === 'cancelled') return 'cancelled';
  return 'pending';
}

const RESULT_TONE_LABELS: Record<ResultTone, string> = {
  passed: 'Принято',
  failed: 'Отклонено',
  cancelled: 'Отменено',
  pending: 'В процессе',
};

export function resultLabel(result: string | null): string {
  return RESULT_TONE_LABELS[resultTone(result)];
}

export function shortServerName(vote: Pick<VoteListItem, 'server_slug' | 'server_name'>): string {
  if (vote.server_slug) return vote.server_slug;
  if (vote.server_name) return vote.server_name;
  return '—';
}

export function serverOptionsFromVotes(items: VoteListItem[]): ServerOption[] {
  const seen = new Map<string, ServerOption>();
  for (const item of items) {
    if (seen.has(item.server_id)) continue;
    seen.set(item.server_id, {
      id: item.server_id,
      display_name: item.server_name,
      slug: item.server_slug,
    });
  }
  return Array.from(seen.values());
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return '—';
  const total = Math.floor(seconds);
  const minutes = Math.floor(total / 60);
  const secs = total % 60;
  if (minutes > 0) return `${minutes}м ${secs}с`;
  return `${secs}с`;
}

export function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function mapChain(
  vote: Pick<VoteListItem, 'map_current' | 'map_next' | 'map_target'>,
): string[] {
  return [vote.map_current, vote.map_next, vote.map_target].filter((entry): entry is string =>
    Boolean(entry),
  );
}
