'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FilterDrawer, LoadMoreFooter } from '@/components/ListControls';
import {
  Badge,
  Button,
  Card,
  CloseIcon,
  IconButton,
  InlineBanner,
  SearchField,
  Toolbar,
  type ToolbarProps,
} from '@/components/ui';
import { apiFetch, apiResult } from '@/lib/api';
import { mergeServerOptions, type ServerOption } from '@/lib/list-filters';
import { mergeById, useCursorList } from '@/lib/use-cursor-list';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { useApiResource, usePolledResource } from '@/lib/use-polled-resource';
import { EnvelopeModal } from './EnvelopeModal';
import { FilterPanel } from './EventFilterPanel';
import { EventList } from './EventList';
import {
  buildCountApiQuery,
  buildExportApiQuery,
  buildListApiQuery,
  buildQueryString,
  type EventFilters,
  type EventListItem,
  type EventListResponse,
  type EventsAppendedBatch,
  EXPORT_ROW_LIMIT,
  eventsBatchAffectsList,
  kindOptionsFromEvents,
  PAGE_LIMIT,
  parseFilters,
  serverOptionsFromEvents,
} from './helpers';

/** Минимальный промежуток между живыми перечитываниями первой страницы. */
const LIVE_REFRESH_MS = 5000;
/** Верхняя граница страниц догонки в одном живом перечитывании (EVENTS-1336). */
const MAX_CATCHUP_PAGES = 10;
/** Верхняя граница длины списка: не даёт долгоживущей вкладке расти вечно. */
const ITEMS_CAP = 1000;

interface ServersResponse {
  items: ServerOption[];
}

const NO_SERVERS: ServerOption[] = [];

const eventId = (event: EventListItem) => event.event_id;

/*
 * Ссылка на выгрузку остаётся обычным `<a>`, а не `ButtonLink`: `next/link`
 * перехватывает клик и уводит в клиентскую навигацию, из-за чего файл не
 * скачивается. Классы повторяют вторичную кнопку размера `md` (§6).
 */
const DOWNLOAD_LINK_CLASS =
  'inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-ctl border border-line bg-raised px-3 text-xs font-medium text-ink no-underline transition-colors duration-150 hover:bg-line-2';

/**
 * Журнал событий: список конвертов с фильтрами и постраничной подгрузкой.
 *
 * Собственного `<h1>` здесь нет ни в одном режиме. Тот же компонент
 * встраивается в `/servers/[id]/events`, где заголовок первого уровня — имя
 * сервера из layout раздела; второй `<h1>` лишил бы экранный диктор
 * единственной опоры. На верхнем уровне заголовок ставит `/events/page.tsx`,
 * а во вложенном режиме здесь появляется только заголовок раздела.
 *
 * @param lockedServerId Показывать события одного сервера; выключает выбор
 *   серверов в фильтрах и включает заголовок раздела.
 */
export function EventsBrowser({ lockedServerId }: { lockedServerId?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const filters = useMemo(() => parseFilters(searchParams), [searchParams]);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const fetchedServers =
    useApiResource<ServersResponse>('/api/v1/servers', { enabled: !lockedServerId }).data?.items ??
    NO_SERVERS;
  const [selected, setSelected] = useState<EventListItem | null>(null);

  const navigate = useCallback(
    (partial: Partial<EventFilters>) => {
      const nextFilters: EventFilters = { ...filters, ...partial };
      const qs = buildQueryString(nextFilters);
      router.replace(qs ? `${pathname}?${qs}` : pathname);
    },
    [filters, pathname, router],
  );

  // Live-refresh bookkeeping. A new first page cancels the pending refresh of the previous query.
  const liveRef = useRef({ inFlight: false, again: false, lastAt: 0 });
  const liveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Set when a live frame arrives while the first page is loading: that frame
  // may postdate the response, so the head is refetched once loading ends.
  const missedWhileLoadingRef = useRef(false);

  const fetchPage = useCallback(
    (cursor: string | null) =>
      apiFetch<EventListResponse>(
        `/api/v1/events?${buildListApiQuery(filters, { cursor, limit: PAGE_LIMIT, lockedServerId })}`,
      ).then((data) => ({ items: data.items, nextCursor: data.next_cursor })),
    [filters, lockedServerId],
  );
  const list = useCursorList({
    fetchPage,
    getId: eventId,
    onRestart: () => {
      missedWhileLoadingRef.current = false;
      // A refresh scheduled under the previous query would merge that query's
      // rows into the list this first page is about to replace.
      if (liveTimerRef.current) clearTimeout(liveTimerRef.current);
      liveTimerRef.current = null;
      liveRef.current = { inFlight: false, again: false, lastAt: 0 };
    },
  });
  const { items, setItems, loading, error, track, replaceList } = list;
  const itemsRef = useRef(items);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  // A failed count is unknown, not zero: `total: 0` would read as "there are no events".
  const count = usePolledResource<{ total: number | null; estimated?: boolean }>(
    `events-count:${lockedServerId ?? ''}:${buildQueryString(filters)}`,
    (signal) =>
      apiFetch(`/api/v1/events/count?${buildCountApiQuery(filters, { lockedServerId })}`, {
        signal,
      }),
  );
  const total = count.data?.total ?? null;
  const totalEstimated = count.data?.estimated === true;
  const addToTotal = count.setData;

  // Живая лента: API шлёт `server.events.appended`, как только в `events`
  // появилась строка, и список подтягивает свежую первую страницу сверху, не
  // трогая уже догруженный хвост. Кадр не несёт самих событий — они приходят
  // через тот же REST с проверкой прав. Не чаще раза в LIVE_REFRESH_MS: в
  // разгар боя строки идут десятками в секунду.
  const refreshHead = useCallback(async () => {
    const live = liveRef.current;
    if (live.inFlight) {
      live.again = true;
      return;
    }
    live.inFlight = true;
    live.lastAt = Date.now();
    const isCurrent = track();
    try {
      // A single first-page refresh only ever sees PAGE_LIMIT=50 new rows: in
      // a busy match, more than 50 events between two live refreshes used to
      // vanish for good, since the cursor picks up only from the *old* head.
      // Walk forward page by page (bounded) until a row already in the list
      // is found, so a burst larger than one page is still caught up on
      // instead of leaving a permanent gap (EVENTS-1336).
      const known = new Set(itemsRef.current.map(eventId));
      let collected: EventListItem[] = [];
      let cursor: string | undefined;
      // Cursor after the last collected row: it resumes paging from there when
      // `collected` replaces the list.
      let tailCursor: string | null = null;
      let joinsKnownRows = false;
      let reachedEnd = false;
      for (let page = 0; page < MAX_CATCHUP_PAGES; page++) {
        const result = await apiResult<EventListResponse>(
          `/api/v1/events?${buildListApiQuery(filters, { limit: PAGE_LIMIT, cursor, lockedServerId })}`,
        );
        if (!result.ok) break;
        const data = result.data;
        collected = collected.concat(data.items);
        tailCursor = data.next_cursor;
        if (data.items.some((event) => known.has(event.event_id))) {
          joinsKnownRows = true;
          break;
        }
        if (!data.next_cursor || data.items.length < PAGE_LIMIT) {
          reachedEnd = true;
          break;
        }
        cursor = data.next_cursor;
      }
      if (!isCurrent()) return;
      const added = collected.filter((event) => !known.has(event.event_id)).length;
      if (added > 0) {
        addToTotal((current) =>
          current?.total == null ? current : { ...current, total: current.total + added },
        );
      }
      // Rows between the fetched prefix and the list's old head are missing
      // when the walk neither met a known row nor reached the end of the data
      // (the page budget ran out, or a page failed). Splicing would leave a
      // silent gap, so the fetched prefix replaces the list instead.
      const hasGap = collected.length > 0 && !joinsKnownRows && !reachedEnd;
      // A long-lived tab must not grow this list forever (EVENTS-1336). The
      // paging cursor points past the loaded tail, so trimming the tail would
      // lose the trimmed rows for good; restart paging from the fetched prefix.
      const overflows = mergeById(collected, itemsRef.current, eventId).length > ITEMS_CAP;
      if (hasGap || overflows) {
        replaceList(collected, tailCursor);
        return;
      }
      setItems((prev) => mergeById(collected, prev, eventId));
    } catch {
      // Живое обновление — надбавка; при ошибке список просто ждёт следующего кадра.
    } finally {
      live.inFlight = false;
      if (live.again && isCurrent()) {
        live.again = false;
        liveTimerRef.current = setTimeout(() => {
          // Without this reset, `onEventsAppended`'s
          // `if (liveTimerRef.current) return;` guard permanently blocks any
          // further live refresh once this retry timer has fired once
          // (EVENTS-551).
          liveTimerRef.current = null;
          void refreshHead();
        }, LIVE_REFRESH_MS);
      }
    }
  }, [filters, lockedServerId, track, replaceList, setItems, addToTotal]);

  const scheduleHeadRefresh = useCallback(() => {
    if (liveTimerRef.current) return;
    const wait = Math.max(0, liveRef.current.lastAt + LIVE_REFRESH_MS - Date.now());
    liveTimerRef.current = setTimeout(() => {
      liveTimerRef.current = null;
      void refreshHead();
    }, wait);
  }, [refreshHead]);

  const onEventsAppended = useCallback(
    (event: { data: EventsAppendedBatch }) => {
      if (!eventsBatchAffectsList(event.data, filters, lockedServerId)) return;
      if (loading) {
        missedWhileLoadingRef.current = true;
        return;
      }
      scheduleHeadRefresh();
    },
    [filters, loading, lockedServerId, scheduleHeadRefresh],
  );
  useLiveSubscription('server.events.appended', onEventsAppended);
  useEffect(() => {
    if (loading || error || !missedWhileLoadingRef.current) return;
    missedWhileLoadingRef.current = false;
    scheduleHeadRefresh();
  }, [loading, error, scheduleHeadRefresh]);
  useEffect(
    () => () => {
      if (liveTimerRef.current) clearTimeout(liveTimerRef.current);
      liveTimerRef.current = null;
    },
    [],
  );

  const serverOptions = useMemo(
    () => mergeServerOptions(fetchedServers, serverOptionsFromEvents(items)),
    [fetchedServers, items],
  );

  const kindOptions = useMemo(() => kindOptionsFromEvents(items), [items]);

  const exportHref = `/api/v1/events/export?${buildExportApiQuery(filters, { lockedServerId })}`;

  const filtersApplied =
    filters.kinds.length > 0 ||
    filters.servers.length > 0 ||
    filters.playerQuery !== '' ||
    filters.ruleId !== '' ||
    filters.preset !== 'all';

  const resetFilters = useCallback(() => {
    navigate({
      kinds: [],
      servers: [],
      playerQuery: '',
      ruleId: '',
      preset: 'all',
      from: '',
      to: '',
    });
  }, [navigate]);

  const resetProps: ToolbarProps = filtersApplied
    ? { onReset: resetFilters, resetLabel: 'Сбросить фильтр' }
    : {};

  const filterPanel = (
    <FilterPanel
      filters={filters}
      servers={serverOptions}
      kinds={kindOptions}
      lockedServerId={lockedServerId}
      onChange={navigate}
    />
  );

  return (
    <div className="space-y-4">
      {lockedServerId ? (
        <h2 className="text-[17px] font-semibold text-ink">Журнал событий</h2>
      ) : null}

      {error ? (
        <InlineBanner
          tone="crit"
          title="Не удалось загрузить события"
          description={error}
          action={
            <Button size="sm" onClick={list.retry}>
              Повторить
            </Button>
          }
        />
      ) : null}

      <Toolbar
        search={
          <SearchField
            value={filters.playerQuery}
            onCommit={(next) => navigate({ playerQuery: next.trim() })}
            label="Поиск по игроку"
            placeholder="Ник игрока"
            clearLabel="Очистить поиск"
          />
        }
        filters={
          <Button className="lg:hidden" onClick={() => setDrawerOpen(true)}>
            Фильтры
          </Button>
        }
        {...resetProps}
        summary={total === null ? 'Всего: …' : `Всего: ${totalEstimated ? '≈' : ''}${total}`}
        actions={
          <>
            {total !== null && total > EXPORT_ROW_LIMIT ? (
              <span className="text-xs text-ink-3">
                В выгрузку попадут первые {EXPORT_ROW_LIMIT.toLocaleString('ru-RU')} событий
              </span>
            ) : null}
            <a href={exportHref} className={DOWNLOAD_LINK_CLASS}>
              Экспорт CSV
            </a>
          </>
        }
      />

      {filters.ruleId ? (
        <div className="flex items-center gap-1">
          <Badge tone="accent">Правило: {filters.ruleId.slice(0, 8)}…</Badge>
          <IconButton
            icon={<CloseIcon className="size-3.5" />}
            label="Убрать фильтр по правилу"
            onClick={() => navigate({ ruleId: '' })}
          />
        </div>
      ) : null}

      <div className="flex gap-6">
        <aside className="hidden w-64 shrink-0 lg:block">{filterPanel}</aside>

        <div className="min-w-0 flex-1">
          <Card padding="none">
            <EventList
              items={items}
              loading={loading}
              failed={error !== null}
              filtersApplied={filtersApplied}
              showServer={!lockedServerId}
              onSelect={setSelected}
              onResetFilters={resetFilters}
            />

            <div ref={list.sentinelRef} />

            <LoadMoreFooter
              bordered
              hasMore={list.nextCursor !== null}
              loadingMore={list.loadingMore}
              onLoadMore={list.requestMore}
              endLabel={!loading && items.length > 0 ? 'Больше событий нет' : undefined}
            />
          </Card>
        </div>
      </div>

      <FilterDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)}>
        {filterPanel}
      </FilterDrawer>

      <EnvelopeModal event={selected} onClose={() => setSelected(null)} />
    </div>
  );
}
