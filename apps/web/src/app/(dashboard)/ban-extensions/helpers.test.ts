import { describe, expect, it } from 'vitest';
import {
  allowedTransitions,
  banLengthLabel,
  buildApiQuery,
  buildQueryString,
  type ExtensionItem,
  formatDateTime,
  isExtensionItem,
  isTerminal,
  PAGE_SIZE,
  parseFilters,
  type RequestStatus,
  requestNumberLabel,
  STATUS_FILTERS,
  STATUS_LABELS,
  totalPages,
} from './helpers';

function params(map: Record<string, string>) {
  return { get: (key: string) => map[key] ?? null };
}

describe('parseFilters', () => {
  it('defaults to no status filter on page 1', () => {
    expect(parseFilters(params({}))).toEqual({ status: '', page: 1 });
  });

  it('keeps a known status and a positive page', () => {
    expect(parseFilters(params({ status: 'approved', page: '3' }))).toEqual({
      status: 'approved',
      page: 3,
    });
  });

  it('drops an unknown status and a non-positive page', () => {
    expect(parseFilters(params({ status: 'in_review', page: '0' }))).toEqual({
      status: '',
      page: 1,
    });
    expect(parseFilters(params({ page: 'abc' }))).toEqual({ status: '', page: 1 });
  });
});

describe('buildQueryString', () => {
  it('omits defaults', () => {
    expect(buildQueryString({ status: '', page: 1 })).toBe('');
  });

  it('includes a status and a page beyond the first', () => {
    expect(buildQueryString({ status: 'rejected', page: 2 })).toBe('status=rejected&page=2');
  });
});

describe('buildApiQuery', () => {
  it('always sends page and page_size', () => {
    expect(buildApiQuery({ status: '', page: 1 })).toBe(`page=1&page_size=${PAGE_SIZE}`);
  });

  it('adds the status filter when set', () => {
    expect(buildApiQuery({ status: 'pending', page: 2 }, 50)).toBe(
      'status=pending&page=2&page_size=50',
    );
  });
});

describe('totalPages', () => {
  it('returns 1 for an empty queue', () => {
    expect(totalPages(0)).toBe(1);
  });

  it('rounds up partial pages', () => {
    expect(totalPages(21, 20)).toBe(2);
    expect(totalPages(40, 20)).toBe(2);
  });
});

describe('formatDateTime', () => {
  it('renders an em dash for null and for an unparsable value', () => {
    expect(formatDateTime(null)).toBe('—');
    expect(formatDateTime('not-a-date')).toBe('—');
  });

  it('renders a Russian date for a valid ISO string', () => {
    expect(formatDateTime('2026-07-20T10:00:00.000Z')).toMatch(/2026/);
  });
});

describe('isTerminal', () => {
  it('marks approved and rejected as terminal', () => {
    expect(isTerminal('approved')).toBe(true);
    expect(isTerminal('rejected')).toBe(true);
  });

  it('marks pending and the transient applying claim as open', () => {
    expect(isTerminal('pending')).toBe(false);
    expect(isTerminal('applying')).toBe(false);
  });
});

describe('allowedTransitions', () => {
  it('mirrors the API transition table', () => {
    expect(allowedTransitions('pending')).toEqual(['approved', 'rejected']);
    // 'applying' has no UI decision: a failed enforcement rolls the row back
    // to pending server-side, so the card offers no buttons while it shows.
    expect(allowedTransitions('applying')).toEqual([]);
    expect(allowedTransitions('approved')).toEqual([]);
    expect(allowedTransitions('rejected')).toEqual([]);
  });
});

describe('requestNumberLabel', () => {
  it('prefixes the queue number with a hash', () => {
    expect(requestNumberLabel(12)).toBe('#12');
  });
});

describe('banLengthLabel', () => {
  it('renders permanent for 0 and em dash for null', () => {
    expect(banLengthLabel('0')).toBe('навсегда');
    expect(banLengthLabel(null)).toBe('—');
  });

  it('passes the serialized length through otherwise', () => {
    expect(banLengthLabel('7d')).toBe('7d');
  });
});

describe('isExtensionItem', () => {
  const valid: ExtensionItem = {
    id: 'c0ffee00-c0ff-ee00-c0ff-ee00c0ffee00',
    number: 7,
    status: 'pending',
    ban_length: '30d',
    reason: 'повторный чит после временного бана',
    decision_note: null,
    applied_action_id: null,
    created_at: '2026-10-14T10:00:00.000Z',
    updated_at: '2026-10-14T10:00:00.000Z',
    decided_at: null,
    player: { id: 'p1', name: 'Player One', steam_id64: '76561198000000000' },
    requested_by: { id: 'p2', name: 'Moder' },
    decided_by: null,
    moderation_action: {
      id: 'a1',
      reason: 'aim',
      created_at: '2026-10-13T10:00:00.000Z',
      reverted_at: null,
      ban_length: '7d',
    },
    server: { id: 's1', name: 'Server One' },
  };

  it('accepts a well-formed item', () => {
    expect(isExtensionItem(valid)).toBe(true);
  });

  it('rejects non-objects and missing required fields', () => {
    expect(isExtensionItem(null)).toBe(false);
    expect(isExtensionItem('pending')).toBe(false);
    expect(isExtensionItem({ ...valid, status: 'in_review' })).toBe(false);
    expect(isExtensionItem({ ...valid, ban_length: 30 })).toBe(false);
    expect(isExtensionItem({ ...valid, player: null })).toBe(false);
    expect(isExtensionItem({ ...valid, moderation_action: null })).toBe(false);
  });
});

describe('status label tables', () => {
  it('labels every status', () => {
    const statuses: RequestStatus[] = ['pending', 'applying', 'approved', 'rejected'];
    for (const status of statuses) {
      expect(STATUS_LABELS[status]).toBeTruthy();
    }
  });

  it('offers an "all" option plus one filter per status', () => {
    expect(STATUS_FILTERS[0]).toEqual({ value: '', label: 'Все' });
    expect(STATUS_FILTERS).toHaveLength(5);
  });
});
