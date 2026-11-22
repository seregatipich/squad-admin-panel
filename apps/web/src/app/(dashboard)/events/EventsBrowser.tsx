'use client';

import type { ServerListResponse } from '@squad/shared-types';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DownloadLink } from '@/components/DownloadLink';
import { FilterDrawer, LoadMoreFooter } from '@/components/ListControls';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/shadcn/dropdown-menu';
import {
  Badge,
  Button,
  Card,
  ChevronDownIcon,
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
import { useUrlFilters } from '@/lib/use-url-filters';
import { EnvelopeModal } from './EnvelopeModal';
import { FilterBar, FilterPanel } from './EventFilterPanel';
import { EventList } from './EventList';
import {
  buildCountApiQuery,
  buildExportApiQuery,
  buildListApiQuery,
  buildQueryString,
  type EventListItem,
  type EventListResponse,
  type EventsAppendedBatch,
  EXPORT_ROW_LIMIT,
  eventServer,
  eventsBatchAffectsList,
  kindOptionsFromEvents,
  PAGE_LIMIT,
  parseFilters,
} from './helpers';

/** Минимальный промежуток между живыми перечитываниями первой страницы. */
const LIVE_REFRESH_MS = 5000;
/** Верхняя граница страниц догонки в одном живом перечитывании. */
const MAX_CATCHUP_PAGES = 10;
/** Верхняя граница длины списка: не даёт долгоживущей вкладке расти вечно. */
const ITEMS_CAP = 1000;

const NO_SERVERS: ServerOption[] = [];

const eventId = (event: EventListItem) => event.event_id;

/**
 * Журнал событий: список конвертов с фильтрами и постраничной подгрузкой.
 *
 * Собственного `<h1>` нет: во вложенном режиме `/servers/[id]/events` заголовок первого
 * уровня даёт layout раздела, на верхнем уровне — `/events/page.tsx`.
 *
 * @param lockedServerId Показывать события одного сервера; выключает выбор
 *   серверов в фильтрах и включает заголовок раздела.
 */
export function EventsBrowser({ lockedServerId }: { lockedServerId?: string }) {
  const { filters, navigate } = useUrlFilters(parseFilters, buildQueryString);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const fetchedServers =
    useApiResource<ServerListResponse>('/api/v1/servers', { enabled: !lockedServerId }).data
      ?.items ?? NO_SERVERS;
  const [selected, setSelected] = useState<EventListItem | null>(null);
  // «Идентификатор» — колонка шума, по умолчанию скрыта в «Колонки ▾» (§2.D, P2-10); только вид.
  const [showId, setShowId] = useState(false);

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

  // Живая лента: кадр `server.events.appended` не несёт событий, поэтому список подтягивает
  // первую страницу через REST (с проверкой прав) не чаще раза в LIVE_REFRESH_MS.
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
      // One refresh sees only PAGE_LIMIT new rows and the cursor resumes from the *old* head, so
      // walk forward page by page (bounded) until a known row is found; otherwise a burst larger
      // than one page leaves a permanent gap.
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
      // A long-lived tab must not grow this list forever. The paging cursor points past the
      // loaded tail, so trimming the tail would lose rows; restart paging from the fetched prefix.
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
          // Without this reset, `onEventsAppended`'s `if (liveTimerRef.current) return;` guard blocks
          // every further live refresh once this retry timer has fired.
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
    () => mergeServerOptions(fetchedServers, items, eventServer),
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
          <>
            {/* §2.D: фильтры строкой в тулбаре вместо левой колонки; на телефоне — шторка. */}
            <div className="hidden flex-wrap items-center gap-2 lg:flex">
              <FilterBar
                filters={filters}
                servers={serverOptions}
                kinds={kindOptions}
                lockedServerId={lockedServerId}
                onChange={navigate}
              />
            </div>
            <Button className="lg:hidden" onClick={() => setDrawerOpen(true)}>
              Фильтры
            </Button>
          </>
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
            <DownloadLink href={exportHref}>Экспорт CSV</DownloadLink>
            {/* На телефоне — лента без колонок, меню там не нужно. */}
            <DropdownMenu>
              <DropdownMenuTrigger
                render={<Button size="sm" variant="secondary" className="max-md:hidden" />}
              >
                Колонки
                <ChevronDownIcon aria-hidden className="size-3.5" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-44">
                <DropdownMenuCheckboxItem
                  checked={showId}
                  onCheckedChange={(checked) => setShowId(checked === true)}
                >
                  Идентификатор
                </DropdownMenuCheckboxItem>
              </DropdownMenuContent>
            </DropdownMenu>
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

      <div>
        <div className="min-w-0">
          <Card padding="none">
            <EventList
              items={items}
              loading={loading}
              failed={error !== null}
              filtersApplied={filtersApplied}
              showServer={!lockedServerId}
              showId={showId}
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
