// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appendById, type CursorPage, mergeById, useCursorList } from './use-cursor-list';

interface Row {
  id: string;
}

const rowId = (row: Row) => row.id;
const rows = (...ids: string[]): Row[] => ids.map((id) => ({ id }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('mergeById / appendById', () => {
  it('puts fresh rows first and drops the repeated ones from the tail', () => {
    expect(mergeById(rows('c', 'a'), rows('a', 'b'), rowId).map(rowId)).toEqual(['c', 'a', 'b']);
  });

  it('appends only rows that are not on the list yet', () => {
    expect(appendById(rows('a'), rows('a', 'b'), rowId).map(rowId)).toEqual(['a', 'b']);
  });
});

describe('useCursorList', () => {
  function pageOf(ids: string[], nextCursor: string | null): CursorPage<Row> {
    return { items: rows(...ids), nextCursor };
  }

  it('loads the first page, then appends the next one without duplicates', async () => {
    const fetchPage = vi.fn(async (cursor: string | null) =>
      cursor === null ? pageOf(['a', 'b'], 'next') : pageOf(['b', 'c'], null),
    );
    const { result } = renderHook(() => useCursorList({ fetchPage, getId: rowId }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.items.map(rowId)).toEqual(['a', 'b']);

    await act(async () => result.current.loadMore());
    expect(result.current.items.map(rowId)).toEqual(['a', 'b', 'c']);
    expect(result.current.nextCursor).toBeNull();
  });

  it('drops a page that arrives after the query changed', async () => {
    let releaseStale: (() => void) | undefined;
    const stale = (cursor: string | null) =>
      cursor === null
        ? Promise.resolve(pageOf(['a'], 'next'))
        : new Promise<CursorPage<Row>>((resolve) => {
            releaseStale = () => resolve(pageOf(['stale'], null));
          });
    const fresh = async (cursor: string | null) =>
      cursor === null ? pageOf(['z'], 'fresh-next') : pageOf(['y'], null);
    const { result, rerender } = renderHook(
      ({ fetchPage }) => useCursorList({ fetchPage, getId: rowId }),
      { initialProps: { fetchPage: stale } },
    );
    await waitFor(() => expect(result.current.nextCursor).toBe('next'));
    act(() => {
      void result.current.loadMore();
    });

    rerender({ fetchPage: fresh });
    await waitFor(() => expect(result.current.items.map(rowId)).toEqual(['z']));
    await act(async () => releaseStale?.());

    expect(result.current.items.map(rowId)).toEqual(['z']);
    expect(result.current.nextCursor).toBe('fresh-next');
    expect(result.current.loadingMore).toBe(false);

    await act(async () => result.current.loadMore());
    expect(result.current.items.map(rowId)).toEqual(['z', 'y']);
  });

  it('does not retry a failed next page from the observer, only from requestMore', async () => {
    let onIntersect: IntersectionObserverCallback | undefined;
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: IntersectionObserverCallback) {
          onIntersect = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    const fetchPage = vi.fn(async (cursor: string | null) => {
      if (cursor === null) return pageOf(['a'], 'next');
      throw new Error('boom');
    });
    const { result } = renderHook(() => {
      const list = useCursorList({ fetchPage, getId: rowId });
      list.sentinelRef.current ??= document.createElement('div');
      return list;
    });
    await waitFor(() => expect(onIntersect).toBeDefined());
    const nextPageRequests = () =>
      fetchPage.mock.calls.filter(([cursor]) => cursor !== null).length;
    const intersect = () =>
      act(async () =>
        onIntersect?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as never),
      );

    await intersect();
    expect(nextPageRequests()).toBe(1);
    await intersect();
    expect(nextPageRequests()).toBe(1);

    await act(async () => result.current.requestMore());
    expect(nextPageRequests()).toBe(2);
  });

  it('keeps the rows and resumes paging when retrying a failed next page', async () => {
    let failNext = true;
    const fetchPage = vi.fn(async (cursor: string | null) => {
      if (cursor === null) return pageOf(['a'], 'next');
      if (failNext) throw new Error('boom');
      return pageOf(['b'], null);
    });
    const { result } = renderHook(() => useCursorList({ fetchPage, getId: rowId }));
    await waitFor(() => expect(result.current.nextCursor).toBe('next'));
    await act(async () => result.current.loadMore());
    expect(result.current.error).not.toBeNull();

    failNext = false;
    await act(async () => result.current.retry());
    await waitFor(() => expect(result.current.items.map(rowId)).toEqual(['a', 'b']));
    expect(result.current.error).toBeNull();
    expect(fetchPage.mock.calls.filter(([cursor]) => cursor === null)).toHaveLength(1);
  });

  it('lets onFirstPageError take over a first-page failure', async () => {
    const handled = vi.fn(() => true);
    const fetchPage = async () => {
      throw new Error('forbidden');
    };
    const { result } = renderHook(() =>
      useCursorList<Row>({ fetchPage, getId: rowId, onFirstPageError: handled }),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(handled).toHaveBeenCalledOnce();
    expect(result.current.error).toBeNull();
  });
});
