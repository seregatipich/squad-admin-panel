import { useCallback, useEffect, useRef, useState } from 'react';
import { describeLoadError } from './load-error';

/** One page of a keyset-paginated list. */
export interface CursorPage<T> {
  items: T[];
  nextCursor: string | null;
}

type ItemId = string | number;

/** `fresh` rows first, then the rows of `existing` the fresh page did not repeat. */
export function mergeById<T>(fresh: T[], existing: T[], getId: (item: T) => ItemId): T[] {
  const freshIds = new Set(fresh.map(getId));
  return [...fresh, ...existing.filter((item) => !freshIds.has(getId(item)))];
}

/** `existing` rows followed by the `incoming` rows that are not on the list yet. */
export function appendById<T>(existing: T[], incoming: T[], getId: (item: T) => ItemId): T[] {
  const knownIds = new Set(existing.map(getId));
  return [...existing, ...incoming.filter((item) => !knownIds.has(getId(item)))];
}

export interface CursorListOptions<T, P extends CursorPage<T>> {
  /**
   * Fetches one page (`null` cursor: the first). Memoise it on everything the
   * query depends on: a new identity starts a new list from the first page.
   */
  fetchPage: (cursor: string | null) => Promise<P>;
  /** Row identity, used to drop rows a page repeats. */
  getId: (item: T) => ItemId;
  /** Text of the error banner; defaults to `describeLoadError`. */
  describeError?: (error: unknown) => string;
  /** Called synchronously when a new first page is requested, before the request goes out. */
  onRestart?: () => void;
  /** Called with a first page that is still wanted, for fields the page carries beyond its rows. */
  onFirstPage?: (page: P) => void;
  /** Return `true` to handle a first-page error yourself instead of showing `error`. */
  onFirstPageError?: (error: unknown) => boolean;
}

/**
 * Keyset-paginated list: first page, «Показать ещё», an IntersectionObserver
 * sentinel and head refresh, with every response guarded against a newer query.
 *
 * Each query (a new `fetchPage`, a retry, `replaceList`) starts a generation;
 * responses of an older generation are dropped, so a slow page can neither
 * append rows of the previous filters nor clear a newer request's busy state.
 */
export function useCursorList<T, P extends CursorPage<T> = CursorPage<T>>(
  options: CursorListOptions<T, P>,
) {
  const { fetchPage } = options;
  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  });

  const [items, setItems] = useState<T[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generationRef = useRef(0);
  // Mirrors `loadingMore` without being a `loadMore` dependency: the state
  // value in the deps would recreate `loadMore` (and the observer) on every toggle.
  const loadingMoreRef = useRef(false);
  // Set on a failed `loadMore`: the observer must not retry on its own, or the
  // still-visible sentinel would loop forever. Cleared by a new first page or
  // the visible «Показать ещё» button.
  const loadMoreFailedRef = useRef(false);

  /** Snapshots the current generation; the returned guard turns false once a newer query started. */
  const track = useCallback(() => {
    const generation = generationRef.current;
    return () => generationRef.current === generation;
  }, []);

  const describeError = useCallback(
    (thrown: unknown) => (optionsRef.current.describeError ?? describeLoadError)(thrown),
    [],
  );

  const loadFirstPage = useCallback(() => {
    generationRef.current += 1;
    const isCurrent = track();
    loadMoreFailedRef.current = false;
    loadingMoreRef.current = false;
    optionsRef.current.onRestart?.();
    setLoading(true);
    setError(null);
    // Reset synchronously, not once the response lands: a keyset cursor is
    // bound to the filters it was issued for, and the previous filters' rows
    // must not sit on screen while the new page is in flight.
    setNextCursor(null);
    setItems((prev) => (prev.length === 0 ? prev : []));
    setLoadingMore(false);
    fetchPage(null)
      .then((page) => {
        if (!isCurrent()) return;
        setItems(page.items);
        setNextCursor(page.nextCursor);
        optionsRef.current.onFirstPage?.(page);
      })
      .catch((thrown: unknown) => {
        if (!isCurrent()) return;
        if (optionsRef.current.onFirstPageError?.(thrown)) return;
        setError(describeError(thrown));
      })
      .finally(() => {
        if (isCurrent()) setLoading(false);
      });
  }, [fetchPage, track, describeError]);

  useEffect(() => {
    loadFirstPage();
    return () => {
      generationRef.current += 1;
    };
  }, [loadFirstPage]);

  const loadMore = useCallback(async () => {
    if (!nextCursor || loadingMoreRef.current) return;
    const isCurrent = track();
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const page = await fetchPage(nextCursor);
      if (!isCurrent()) return;
      setItems((prev) => appendById(prev, page.items, optionsRef.current.getId));
      setNextCursor(page.nextCursor);
      setError(null);
      loadMoreFailedRef.current = false;
    } catch (thrown) {
      if (!isCurrent()) return;
      setError(describeError(thrown));
      loadMoreFailedRef.current = true;
    } finally {
      // A superseded request leaves the busy state to whoever superseded it.
      if (isCurrent()) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }, [fetchPage, nextCursor, track, describeError]);

  /** The «Показать ещё» click: unlike the observer, it retries after a failure. */
  const requestMore = useCallback(() => {
    loadMoreFailedRef.current = false;
    void loadMore();
  }, [loadMore]);

  /** A failed page after the first keeps the rows shown: retrying resumes paging instead of restarting. */
  const retry = useCallback(() => {
    if (items.length > 0 && nextCursor) {
      setError(null);
      requestMore();
      return;
    }
    loadFirstPage();
  }, [items.length, nextCursor, requestMore, loadFirstPage]);

  /** Refetches the first page and merges it on top of the loaded rows; failures are ignored. */
  const refreshHead = useCallback(() => {
    const isCurrent = track();
    fetchPage(null)
      .then((page) => {
        if (isCurrent()) setItems((prev) => mergeById(page.items, prev, optionsRef.current.getId));
      })
      .catch(() => {});
  }, [fetchPage, track]);

  /** Replaces the list and its cursor, dropping any page request still in flight. */
  const replaceList = useCallback((nextItems: T[], cursor: string | null) => {
    generationRef.current += 1;
    loadingMoreRef.current = false;
    loadMoreFailedRef.current = false;
    setLoadingMore(false);
    setItems(nextItems);
    setNextCursor(cursor);
  }, []);

  const sentinelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || !nextCursor) return;
    const observer = new IntersectionObserver((entries) => {
      if (loadMoreFailedRef.current) return;
      if (entries.some((entry) => entry.isIntersecting)) void loadMore();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [loadMore, nextCursor]);

  return {
    items,
    setItems,
    nextCursor,
    loading,
    loadingMore,
    error,
    setError,
    loadFirstPage,
    loadMore,
    requestMore,
    retry,
    refreshHead,
    replaceList,
    track,
    sentinelRef,
  };
}
