import { describe, expect, it } from 'vitest';
import {
  buildQueryString,
  defaultFilters,
  externalBansQuery,
  hasActiveFilters,
  parseFilters,
  validateReason,
} from './helpers';

describe('external ban filters', () => {
  it('round-trips through the URL and drops what the API would refuse', () => {
    const filters = parseFilters(new URLSearchParams('source=4&status=active&q=Ivan'));
    expect(filters).toEqual({ source: '4', status: 'active', playerQuery: 'Ivan' });
    expect(buildQueryString(filters)).toBe('source=4&status=active&q=Ivan');
    expect(parseFilters(new URLSearchParams('source=abc&status=weird'))).toEqual(defaultFilters());
    expect(parseFilters(new URLSearchParams('source=0'))).toEqual(defaultFilters());
    expect(parseFilters(new URLSearchParams('permanent=1&offset=50'))).toEqual(defaultFilters());
    expect(buildQueryString(defaultFilters())).toBe('');
  });

  it('builds only real query keys', () => {
    expect(externalBansQuery(defaultFilters())).toEqual({
      sourceId: undefined,
      playerId: undefined,
      active: undefined,
      cursor: null,
      limit: 50,
    });
    expect(
      externalBansQuery(
        { source: '4', status: 'inactive', playerQuery: 'x' },
        { cursor: 'c', playerId: 9 },
      ),
    ).toMatchObject({ sourceId: 4, playerId: 9, active: false, cursor: 'c' });
    expect(externalBansQuery({ ...defaultFilters(), status: 'active' }).active).toBe(true);
  });

  it('knows when a filter is applied', () => {
    expect(hasActiveFilters(defaultFilters())).toBe(false);
    expect(hasActiveFilters({ ...defaultFilters(), playerQuery: 'a' })).toBe(true);
  });
});

describe('validateReason', () => {
  it('accepts an empty reason (the backend uses the external one) and a normal one', () => {
    expect(validateReason('')).toBeNull();
    expect(validateReason('  ')).toBeNull();
    expect(validateReason('обход бана')).toBeNull();
  });

  it('refuses a reason over 500 characters or with control characters', () => {
    expect(validateReason('я'.repeat(500))).toBeNull();
    expect(validateReason('я'.repeat(501))).not.toBeNull();
    expect(validateReason('a\u0007b')).not.toBeNull();
  });
});
