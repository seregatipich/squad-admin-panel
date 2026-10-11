/**
 * Pure view helpers for the ban-appeal queue (MOD-5, #62). Kept free of React
 * so the filter/URL round-trip and the status vocabulary can be unit-tested
 * without rendering.
 */

import { APPEAL_TRANSITIONS, type AppealStatus } from '@squad/shared-types';
import type { ParamsLike } from '@/lib/list-filters';
import { parseQueueFilters, type QueueFilters } from '@/lib/queue-filters';

export type { AppealStatus };

export const NOTE_MAX = 2000;

export type AppealFilters = QueueFilters<AppealStatus>;

export const STATUS_LABELS: Record<AppealStatus, string> = {
  pending: 'На рассмотрении',
  in_review: 'В работе',
  approved: 'Одобрена',
  rejected: 'Отклонена',
};

export const STATUS_FILTERS: Array<{ value: '' | AppealStatus; label: string }> = [
  { value: '', label: 'Все' },
  { value: 'pending', label: 'На рассмотрении' },
  { value: 'in_review', label: 'В работе' },
  { value: 'approved', label: 'Одобренные' },
  { value: 'rejected', label: 'Отклонённые' },
];

/** Reads the queue filters out of the URL, discarding anything unrecognized. */
export function parseFilters(params: ParamsLike): AppealFilters {
  return parseQueueFilters(params, Object.keys(STATUS_LABELS) as AppealStatus[]);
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

/** True once an appeal has been decided and can no longer change status. */
export function isTerminal(status: AppealStatus): boolean {
  return APPEAL_TRANSITIONS[status].length === 0;
}

/** The statuses an appeal in `status` may still move to. */
export function allowedTransitions(status: AppealStatus): readonly AppealStatus[] {
  return APPEAL_TRANSITIONS[status];
}

/** Human-readable queue number, e.g. `#12`. */
export function appealNumberLabel(value: number): string {
  return `#${value}`;
}
