import { describe, expect, it } from 'vitest';
import { COMMON_DATE_PRESETS } from './date-range';
import {
  mergeServerOptions,
  parsePeriod,
  setDateRangeParams,
  setPeriodParams,
  splitCsv,
  toggleValue,
} from './list-filters';

describe('parsePeriod', () => {
  it('falls back to all for an unknown preset and trims the custom bounds', () => {
    const unknown = parsePeriod(new URLSearchParams('preset=decade'), COMMON_DATE_PRESETS);
    expect(unknown).toEqual({ preset: 'all', from: '', to: '' });

    const custom = parsePeriod(
      new URLSearchParams('preset=custom&from= 2026-01-01 &to=2026-01-31'),
      COMMON_DATE_PRESETS,
    );
    expect(custom).toEqual({ preset: 'custom', from: '2026-01-01', to: '2026-01-31' });
  });
});

describe('setPeriodParams', () => {
  it('writes the bounds only for the custom preset and nothing for all', () => {
    const all = new URLSearchParams();
    setPeriodParams(all, { preset: 'all', from: '2026-01-01', to: '' });
    expect(all.toString()).toBe('');

    const week = new URLSearchParams();
    setPeriodParams(week, { preset: 'week', from: '2026-01-01', to: '2026-01-02' });
    expect(week.toString()).toBe('preset=week');

    const custom = new URLSearchParams();
    setPeriodParams(custom, { preset: 'custom', from: '2026-01-01', to: '' });
    expect(custom.toString()).toBe('preset=custom&from=2026-01-01');
  });
});

describe('setDateRangeParams', () => {
  it('writes ISO bounds for a rolling preset and none for all', () => {
    const now = new Date('2026-07-31T12:00:00.000Z');
    const params = new URLSearchParams();
    setDateRangeParams(params, { preset: '30days', from: '', to: '' }, now);
    expect(params.get('dateTo')).toBe(now.toISOString());
    expect(params.get('dateFrom')).toBe(new Date(now.getTime() - 30 * 86_400_000).toISOString());

    const unbounded = new URLSearchParams();
    setDateRangeParams(unbounded, { preset: 'all', from: '', to: '' }, now);
    expect(unbounded.toString()).toBe('');
  });
});

describe('toggleValue', () => {
  it('adds and removes values immutably', () => {
    expect(toggleValue(['a'], 'b')).toEqual(['a', 'b']);
    expect(toggleValue(['a', 'b'], 'a')).toEqual(['b']);
    const source = ['a'];
    toggleValue(source, 'b');
    expect(source).toEqual(['a']);
  });
});

describe('splitCsv / mergeServerOptions', () => {
  it('drops blanks around comma-separated values', () => {
    expect(splitCsv(' a, ,b,')).toEqual(['a', 'b']);
    expect(splitCsv(null)).toEqual([]);
  });

  it('keeps the fetched server over one seen on rows, skips rows without a server and sorts by name', () => {
    const rows = [
      { server: { id: 's2', display_name: 'ignored', slug: null } },
      { server: { id: 's1', display_name: null, slug: 'alpha' } },
      { server: { id: 's1', display_name: 'repeat', slug: null } },
      { server: null },
    ];
    const merged = mergeServerOptions(
      [{ id: 's2', display_name: 'Beta', slug: null }],
      rows,
      (row) => row.server,
    );
    expect(merged.map((option) => option.display_name ?? option.slug)).toEqual(['alpha', 'Beta']);
  });
});
