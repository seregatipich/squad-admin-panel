'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FilterDrawer, LoadMoreFooter } from '@/components/ListControls';
import { Button, Card, InlineBanner, PageContainer, PageHeader } from '@/components/ui';
import { ApiError, apiFetch } from '@/lib/api';
import { mergeServerOptions, type ServerOption } from '@/lib/list-filters';
import { announcesMatchBoundary } from '@/lib/live-bus';
import { useCursorList } from '@/lib/use-cursor-list';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { usePolledResource } from '@/lib/use-polled-resource';
import {
  arrivedByHistoryTraversal,
  buildCountApiQuery,
  buildExportUrl,
  buildListApiQuery,
  buildQueryString,
  clearMatchListScroll,
  isOpenMatch,
  type MatchFilters,
  type MatchListItem,
  type MatchListScrollSnapshot,
  nextSort,
  PAGE_LIMIT,
  parseFilters,
  readMatchListScroll,
  saveMatchListScroll,
  serverOptionsFromMatches,
  shouldDelayMatchScrollRestore,
} from './helpers';
import { MatchFilterPanel } from './MatchFilterPanel';
import { MatchTable } from './MatchTable';
import {
  describeMatchError,
  parseMatchCount,
  parseMatchListResponse,
  parseServerOptions,
} from './response-parsers';

/*
 * Ссылка на выгрузку остаётся обычным `<a>`, а не `ButtonLink`: `next/link`
 * перехватывает клик и уводит в клиентскую навигацию, из-за чего файл не
 * скачивается. Классы повторяют вторичную кнопку размера `md` (§6).
 */
const DOWNLOAD_LINK_CLASS =
  'inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-ctl border border-line bg-raised px-3 text-xs font-medium text-ink no-underline transition-colors duration-150 hover:bg-line-2';

const NO_SERVERS: ServerOption[] = [];

const matchId = (match: MatchListItem) => match.id;

export function MatchesBrowser() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const filters = useMemo(() => parseFilters(searchParams), [searchParams]);
  const currentListHref = useMemo(() => {
    const query = searchParams.toString();
    return query ? `${pathname}?${query}` : pathname;
  }, [pathname, searchParams]);

  /** The viewer lacks `events:view`, which every matches endpoint requires: retrying cannot help. */
  const [forbidden, setForbidden] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [now, setNow] = useState<Date>(() => new Date());
  const scrollRestoreRef = useRef<MatchListScrollSnapshot | null>(null);
  const scrollRestoreFrameRef = useRef<number | null>(null);
  const scrollRestoreLoadAttemptsRef = useRef(0);
  const restoredScrollHrefRef = useRef<string | null>(null);

  useEffect(() => {
    // The snapshot only serves a Back/Forward return from a match card; on any
    // other visit it is stale and is dropped.
    if (arrivedByHistoryTraversal()) {
      scrollRestoreRef.current = readMatchListScroll(window.sessionStorage, currentListHref);
    } else {
      scrollRestoreRef.current = null;
      clearMatchListScroll(window.sessionStorage, currentListHref);
    }
    restoredScrollHrefRef.current = null;
    scrollRestoreLoadAttemptsRef.current = 0;
  }, [currentListHref]);

  useEffect(
    () => () => {
      if (scrollRestoreFrameRef.current !== null) {
        window.cancelAnimationFrame(scrollRestoreFrameRef.current);
      }
    },
    [],
  );

  const navigate = useCallback(
    (partial: Partial<MatchFilters>) => {
      const nextFilters: MatchFilters = { ...filters, ...partial };
      const qs = buildQueryString(nextFilters);
      router.replace(qs ? `${pathname}?${qs}` : pathname);
    },
    [filters, pathname, router],
  );

  const fetchPage = useCallback(
    (cursor: string | null) =>
      apiFetch<unknown>(
        `/api/v1/matches?${buildListApiQuery(filters, { cursor, limit: PAGE_LIMIT })}`,
      )
        .then(parseMatchListResponse)
        .then((data) => ({ items: data.items, nextCursor: data.next_cursor })),
    [filters],
  );
  const list = useCursorList({
    fetchPage,
    getId: matchId,
    describeError: describeMatchError,
    onRestart: () => setForbidden(false),
    onFirstPageError: (err) => {
      if (!(err instanceof ApiError && err.status === 403)) return false;
      setForbidden(true);
      return true;
    },
  });
  const { items, nextCursor, loading, loadingMore, error, loadMore, refreshHead } = list;

  // A failed count leaves `total` unknown ("…") rather than folding into 0.
  const total =
    usePolledResource<number>(`matches-count:${buildQueryString(filters)}`, (signal) =>
      apiFetch<unknown>(`/api/v1/matches/count?${buildCountApiQuery(filters)}`, { signal }).then(
        parseMatchCount,
      ),
    ).data ?? null;

  const fetchedServers =
    usePolledResource<ServerOption[]>('servers', (signal) =>
      apiFetch<unknown>('/api/v1/servers', { signal }).then(parseServerOptions),
    ).data ?? NO_SERVERS;

  const hasOpenMatch = useMemo(() => items.some(isOpenMatch), [items]);
  useEffect(() => {
    if (!hasOpenMatch) return;
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, [hasOpenMatch]);

  useEffect(() => {
    if (loading) return;
    const snapshot = scrollRestoreRef.current;
    if (!snapshot || snapshot.href !== currentListHref) return;
    if (restoredScrollHrefRef.current === currentListHref) return;

    const scrollHeight = Math.max(
      document.documentElement.scrollHeight,
      document.body?.scrollHeight ?? 0,
    );
    if (
      shouldDelayMatchScrollRestore(
        snapshot.scrollY,
        window.innerHeight,
        scrollHeight,
        nextCursor !== null,
      ) &&
      !loadingMore &&
      !error &&
      scrollRestoreLoadAttemptsRef.current < 20
    ) {
      scrollRestoreLoadAttemptsRef.current += 1;
      void loadMore();
      return;
    }

    if (scrollRestoreFrameRef.current !== null) {
      window.cancelAnimationFrame(scrollRestoreFrameRef.current);
    }
    scrollRestoreFrameRef.current = window.requestAnimationFrame(() => {
      window.scrollTo(0, snapshot.scrollY);
      clearMatchListScroll(window.sessionStorage, currentListHref);
      scrollRestoreRef.current = null;
      restoredScrollHrefRef.current = currentListHref;
      scrollRestoreFrameRef.current = null;
    });
  }, [currentListHref, error, loadMore, loading, loadingMore, nextCursor]);

  const refreshHeadIfNewestFirst = useCallback(() => {
    if (filters.sort === 'started_at' && filters.order === 'desc') refreshHead();
  }, [filters.sort, filters.order, refreshHead]);
  /*
   * There is no `match.started`/`match.ended` live-bus event: nothing
   * publishes it (log-ingest only writes match.* rows to Redis Streams and
   * the `events` table), so subscribing to it here was a dead listener
   * (MATCHES-1296). New matches do reach the browser as
   * `server.events.appended` batches, the same signal EventsBrowser uses.
   */
  const onEventsAppended = useCallback(
    (event: { data: { server_id: string | null; kinds: string[] } }) => {
      if (announcesMatchBoundary(event.data)) refreshHeadIfNewestFirst();
    },
    [refreshHeadIfNewestFirst],
  );
  useLiveSubscription('server.events.appended', onEventsAppended);

  const serverOptions = useMemo(
    () => mergeServerOptions(fetchedServers, serverOptionsFromMatches(items)),
    [fetchedServers, items],
  );

  /**
   * Строка списка — настоящая ссылка, поэтому переход делает браузер. Снимок
   * прокрутки успевает сохраниться в обработчике клика: он выполняется до того,
   * как `next/link` начинает навигацию.
   */
  const rememberScroll = useCallback(
    (id: string) => {
      saveMatchListScroll(window.sessionStorage, currentListHref, window.scrollY, id);
    },
    [currentListHref],
  );

  const exportUrl = useMemo(() => buildExportUrl(filters), [filters]);

  const filtersApplied =
    filters.layer.trim() !== '' ||
    filters.servers.length > 0 ||
    filters.playerId !== '' ||
    filters.preset !== 'all';

  return (
    <PageContainer>
      <PageHeader
        title="Матчи"
        meta={<span>всего: {total === null ? '…' : total}</span>}
        actions={
          <>
            <a href={exportUrl} className={DOWNLOAD_LINK_CLASS}>
              Экспорт CSV
            </a>
            <Button className="lg:hidden" onClick={() => setDrawerOpen(true)}>
              Фильтры
            </Button>
          </>
        }
      />

      {forbidden ? (
        <InlineBanner
          tone="warn"
          title="Недостаточно прав для просмотра матчей"
          description="Список матчей открывается по праву «Просмотр событий» (events:view). Запросите его у администратора панели."
        />
      ) : null}

      {error ? (
        <InlineBanner
          tone="crit"
          title="Не удалось загрузить список матчей"
          description={error}
          action={
            <Button size="sm" onClick={list.loadFirstPage}>
              Повторить
            </Button>
          }
        />
      ) : null}

      <div className="flex gap-6">
        <aside className="hidden w-64 shrink-0 lg:block">
          <Card>
            <MatchFilterPanel filters={filters} servers={serverOptions} onChange={navigate} />
          </Card>
        </aside>

        <div className="min-w-0 flex-1 space-y-3">
          <Card padding="none">
            <MatchTable
              items={items}
              loading={loading}
              failed={error !== null || forbidden}
              filters={filters}
              filtersApplied={filtersApplied}
              now={now}
              onSort={(column) => navigate(nextSort(filters, column))}
              onOpen={rememberScroll}
              listHref={currentListHref}
            />
          </Card>

          <div ref={list.sentinelRef} />

          <LoadMoreFooter
            hasMore={nextCursor !== null}
            loadingMore={loadingMore}
            onLoadMore={list.requestMore}
            endLabel={!loading && items.length > 0 ? 'Больше матчей нет' : undefined}
          />
        </div>
      </div>

      <FilterDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)}>
        <MatchFilterPanel filters={filters} servers={serverOptions} onChange={navigate} />
      </FilterDrawer>
    </PageContainer>
  );
}
