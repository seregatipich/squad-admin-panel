/**
 * Pure view helpers for the ban-extension request queue. Kept free of React
 * so the filter/URL round-trip and the status vocabulary can be unit-tested
 * without rendering.
 */

export type RequestStatus = 'pending' | 'applying' | 'approved' | 'rejected';

export const PAGE_SIZE = 20;
export const NOTE_MAX = 2000;

export interface ExtensionFilters {
  status: '' | RequestStatus;
  page: number;
}

export const STATUS_LABELS: Record<RequestStatus, string> = {
  pending: 'На рассмотрении',
  applying: 'Применяется',
  approved: 'Одобрено',
  rejected: 'Отклонено',
};

export const STATUS_FILTERS: Array<{ value: '' | RequestStatus; label: string }> = [
  { value: '', label: 'Все' },
  { value: 'pending', label: 'На рассмотрении' },
  { value: 'applying', label: 'Применяется' },
  { value: 'approved', label: 'Одобренные' },
  { value: 'rejected', label: 'Отклонённые' },
];

/**
 * `pending` is claimable either way; `applying` is the transient claim an
 * approve holds while AdminBan is in flight — no UI action may follow it
 * (a failed enforcement rolls the row back to `pending` server-side).
 */
const TRANSITIONS: Record<RequestStatus, RequestStatus[]> = {
  pending: ['approved', 'rejected'],
  applying: [],
  approved: [],
  rejected: [],
};

function isRequestStatus(value: string | null): value is RequestStatus {
  return (
    value === 'pending' || value === 'applying' || value === 'approved' || value === 'rejected'
  );
}

interface ParamsLike {
  get(key: string): string | null;
}

/** Reads the queue filters out of the URL, discarding anything unrecognized. */
export function parseFilters(params: ParamsLike): ExtensionFilters {
  const statusRaw = params.get('status');
  const pageRaw = Number.parseInt(params.get('page') ?? '1', 10);
  return {
    status: isRequestStatus(statusRaw) ? statusRaw : '',
    page: Number.isFinite(pageRaw) && pageRaw > 0 ? pageRaw : 1,
  };
}

/** Serializes filters back into the browser URL, omitting defaults. */
export function buildQueryString(filters: ExtensionFilters): string {
  const params = new URLSearchParams();
  if (filters.status) params.set('status', filters.status);
  if (filters.page > 1) params.set('page', String(filters.page));
  return params.toString();
}

/** Serializes filters into the `GET /api/v1/ban-extensions` query string. */
export function buildApiQuery(filters: ExtensionFilters, pageSize: number = PAGE_SIZE): string {
  const params = new URLSearchParams();
  if (filters.status) params.set('status', filters.status);
  params.set('page', String(filters.page));
  params.set('page_size', String(pageSize));
  return params.toString();
}

export function totalPages(total: number, pageSize: number = PAGE_SIZE): number {
  if (total <= 0) return 1;
  return Math.ceil(total / pageSize);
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

/**
 * True once a request has been *decided* (approved/rejected). `applying` is
 * not terminal: it is the transient claim an approve holds while AdminBan is
 * in flight — the card shows neither decision buttons nor the "decided at"
 * footer for it.
 */
export function isTerminal(status: RequestStatus): boolean {
  return status === 'approved' || status === 'rejected';
}

/** The statuses a request in `status` may still move to. */
export function allowedTransitions(status: RequestStatus): RequestStatus[] {
  return TRANSITIONS[status];
}

/** Human-readable queue number, e.g. `#12`. */
export function requestNumberLabel(value: number): string {
  return `#${value}`;
}

/** `ban_length` in the RCON `AdminBan` format: `0` = permanent. */
export function banLengthLabel(length: string | null): string {
  if (length === null) return '—';
  if (length === '0') return 'навсегда';
  return length;
}

/**
 * One queue item as `GET /api/v1/ban-extensions` serializes it. The API
 * response is trusted-but-verified by a shallow runtime check rather than a
 * shared-types schema — the queue predates a contract package entry.
 */
export interface ExtensionItem {
  id: string;
  number: number;
  status: RequestStatus;
  ban_length: string;
  reason: string;
  decision_note: string | null;
  applied_action_id: string | null;
  created_at: string;
  updated_at: string;
  decided_at: string | null;
  player: { id: string; name: string; steam_id64: string | null };
  requested_by: { id: string; name: string };
  decided_by: { id: string; name: string } | null;
  moderation_action: {
    id: string;
    reason: string | null;
    created_at: string;
    reverted_at: string | null;
    ban_length: string | null;
  };
  server: { id: string; name: string };
}

/** Minimal structural check so a malformed payload fails loudly, not silently. */
export function isExtensionItem(value: unknown): value is ExtensionItem {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === 'string' &&
    typeof v.number === 'number' &&
    isRequestStatus(typeof v.status === 'string' ? v.status : null) &&
    typeof v.ban_length === 'string' &&
    typeof v.created_at === 'string' &&
    typeof v.player === 'object' &&
    v.player !== null &&
    typeof (v.player as Record<string, unknown>).name === 'string' &&
    typeof v.moderation_action === 'object' &&
    v.moderation_action !== null &&
    typeof v.server === 'object' &&
    v.server !== null
  );
}
