import {
  type ReadonlyURLSearchParams,
  usePathname,
  useRouter,
  useSearchParams,
} from 'next/navigation';
import { useCallback, useMemo } from 'react';

/**
 * Filters of a list page kept in its URL query: parsed from the current
 * search params, changed by replacing the URL (no history entry).
 *
 * @param parse Reads the filters from the search params; must be a stable reference.
 * @param build Serializes filters into a query string, empty for the defaults.
 * @param adjust Optionally fixes up the merged filters, e.g. back to page 1 on a filter change.
 * @returns The parsed `filters` and `navigate`, which merges a partial change into them.
 */
export function useUrlFilters<F extends object>(
  parse: (params: ReadonlyURLSearchParams) => F,
  build: (filters: F) => string,
  adjust?: (next: F, partial: Partial<F>) => F,
) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const filters = useMemo(() => parse(searchParams), [parse, searchParams]);

  const navigate = useCallback(
    (partial: Partial<F>) => {
      const merged = { ...filters, ...partial };
      const query = build(adjust ? adjust(merged, partial) : merged);
      router.replace(query ? `${pathname}?${query}` : pathname);
    },
    [filters, pathname, router, build, adjust],
  );

  return { filters, navigate };
}

/** `useUrlFilters` adjuster for paged lists: any change but a page change goes back to page 1. */
export function backToFirstPage<F extends { page: number }>(next: F, partial: Partial<F>): F {
  return { ...next, page: partial.page ?? 1 };
}
