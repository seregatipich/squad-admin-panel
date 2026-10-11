import { describe, expect, it } from 'vitest';
import {
  buildQueueApiQuery,
  buildQueueQueryString,
  parseQueueFilters,
  QUEUE_PAGE_SIZE,
  totalPages,
} from './queue-filters';

const STATUSES = ['pending', 'approved'] as const;

function params(query: string): URLSearchParams {
  return new URLSearchParams(query);
}

describe('parseQueueFilters', () => {
  it('defaults to no status filter on page 1', () => {
    expect(parseQueueFilters(params(''), STATUSES)).toEqual({ status: '', page: 1 });
  });

  it('keeps a known status and a positive page', () => {
    expect(parseQueueFilters(params('status=approved&page=3'), STATUSES)).toEqual({
      status: 'approved',
      page: 3,
    });
  });

  it('drops an unknown status and a non-positive or non-numeric page', () => {
    expect(parseQueueFilters(params('status=bogus&page=0'), STATUSES)).toEqual({
      status: '',
      page: 1,
    });
    expect(parseQueueFilters(params('page=-2'), STATUSES).page).toBe(1);
    expect(parseQueueFilters(params('page=abc'), STATUSES).page).toBe(1);
  });
});

describe('buildQueueQueryString', () => {
  it('omits defaults', () => {
    expect(buildQueueQueryString({ status: '', page: 1 })).toBe('');
  });

  it('includes a status and a page beyond the first', () => {
    expect(buildQueueQueryString({ status: 'approved', page: 2 })).toBe('status=approved&page=2');
  });
});

describe('buildQueueApiQuery', () => {
  it('always sends page and page_size', () => {
    expect(buildQueueApiQuery({ status: '', page: 1 })).toBe(`page=1&page_size=${QUEUE_PAGE_SIZE}`);
  });

  it('adds the status filter and honours the page size', () => {
    expect(buildQueueApiQuery({ status: 'pending', page: 2 }, 50)).toBe(
      'status=pending&page=2&page_size=50',
    );
  });
});

describe('totalPages', () => {
  it('is at least 1 for an empty queue', () => {
    expect(totalPages(0)).toBe(1);
    expect(totalPages(-5)).toBe(1);
  });

  it('rounds partial pages up', () => {
    expect(totalPages(20)).toBe(1);
    expect(totalPages(21)).toBe(2);
    expect(totalPages(41, 20)).toBe(3);
  });
});
