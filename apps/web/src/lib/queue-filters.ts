import type { ParamsLike } from './list-filters';

/** Rows per page of a moderation queue (appeals, reports). */
export const QUEUE_PAGE_SIZE = 20;

/** URL filters of a status-filtered, page-numbered moderation queue. */
export interface QueueFilters<S extends string> {
  status: '' | S;
  page: number;
}

/**
 * Reads the queue filters from the page URL, discarding a status outside
 * `statuses` and a page that is not a positive integer.
 */
export function parseQueueFilters<S extends string>(
  params: ParamsLike,
  statuses: readonly S[],
): QueueFilters<S> {
  const status = params.get('status');
  const page = Number.parseInt(params.get('page') ?? '1', 10);
  return {
    status: statuses.find((entry) => entry === status) ?? '',
    page: Number.isFinite(page) && page > 0 ? page : 1,
  };
}

/** Serializes the filters into the page URL, omitting defaults. */
export function buildQueueQueryString(filters: QueueFilters<string>): string {
  const params = new URLSearchParams();
  if (filters.status) params.set('status', filters.status);
  if (filters.page > 1) params.set('page', String(filters.page));
  return params.toString();
}

/** Serializes the filters into the list API's query string; page and page size are always sent. */
export function buildQueueApiQuery(
  filters: QueueFilters<string>,
  pageSize: number = QUEUE_PAGE_SIZE,
): string {
  const params = new URLSearchParams();
  if (filters.status) params.set('status', filters.status);
  params.set('page', String(filters.page));
  params.set('page_size', String(pageSize));
  return params.toString();
}

/** Page count for `total` rows; an empty queue still has one page. */
export function totalPages(total: number, pageSize: number = QUEUE_PAGE_SIZE): number {
  return total <= 0 ? 1 : Math.ceil(total / pageSize);
}
