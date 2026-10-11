// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const { replace, params } = vi.hoisted(() => ({
  replace: vi.fn(),
  params: new URLSearchParams('q=abc&page=3'),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace }),
  usePathname: () => '/list',
  useSearchParams: () => params,
}));

import { useUrlFilters } from './use-url-filters';

interface Filters {
  q: string;
  page: number;
}

const parse = (search: { get(key: string): string | null }): Filters => ({
  q: search.get('q') ?? '',
  page: Number(search.get('page') ?? '1'),
});
const build = (filters: Filters) =>
  new URLSearchParams(
    Object.entries(filters).flatMap(([key, value]) => (value ? [[key, String(value)]] : [])),
  ).toString();

describe('useUrlFilters', () => {
  it('parses the current search params', () => {
    const { result } = renderHook(() => useUrlFilters(parse, build));
    expect(result.current.filters).toEqual({ q: 'abc', page: 3 });
  });

  it('replaces the URL with the merged filters', () => {
    const { result } = renderHook(() => useUrlFilters(parse, build));
    result.current.navigate({ q: 'xyz' });
    expect(replace).toHaveBeenLastCalledWith('/list?q=xyz&page=3');
  });

  it('applies the adjuster and drops the query when everything is default', () => {
    const { result } = renderHook(() =>
      useUrlFilters(parse, build, (next, partial) => ({ ...next, page: partial.page ?? 0 })),
    );
    result.current.navigate({ q: '' });
    expect(replace).toHaveBeenLastCalledWith('/list');
  });
});
