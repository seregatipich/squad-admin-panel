'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FilterDrawer, LoadMoreFooter } from '@/components/ListControls';
import { LoadFailureState } from '@/components/LoadFailureState';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/shadcn/dropdown-menu';
import {
  Button,
  Card,
  ChevronDownIcon,
  EmptyState,
  InlineBanner,
  SearchField,
  Toolbar,
  type ToolbarProps,
} from '@/components/ui';
import { classifyLoadFailure } from '@/lib/data/access';
import type { EventRecord, PlayerSummary, ServerRef } from '@/lib/data/dto';
import { exportEvents, listEvents } from '@/lib/data/events';
import { type PlayerRefResolution, playerLabel, resolvePlayerId } from '@/lib/data/players';
import { listServerRefs } from '@/lib/data/servers';
import { mergeById, useCursorList } from '@/lib/use-cursor-list';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { usePolledResource } from '@/lib/use-polled-resource';
import { useUrlFilters } from '@/lib/use-url-filters';
import { EnvelopeModal } from './EnvelopeModal';
import { FilterBar, FilterPanel } from './EventFilterPanel';
import { EventList } from './EventList';
import {
  buildQueryString,
  defaultFilters,
  type EventsAppendedBatch,
  eventKey,
  eventsBatchAffectsList,
  eventsQuery,
  hasActiveFilters,
  PAGE_LIMIT,
  parseFilters,
} from './helpers';

/** Минимальный промежуток между живыми перечитываниями первой страницы. */
const LIVE_REFRESH_MS = 5000;
/** Верхняя граница страниц догонки в одном живом перечитывании. */
const MAX_CATCHUP_PAGES = 10;
/** Верхняя граница длины списка: не даёт долгоживущей вкладке расти вечно. */
const ITEMS_CAP = 1000;

const NO_SERVERS: readonly ServerRef[] = [];

/** Фильтр игрока: `GET /events` принимает только `players.id`, ник и SteamID сводятся к нему. */
type PlayerFilterState =
  | PlayerRefResolution
  | { readonly kind: 'resolving' }
  | { readonly kind: 'failed'; readonly error: unknown };

function usePlayerId(query: string): PlayerFilterState {
  const [resolved, setResolved] = useState<{ query: string; state: PlayerFilterState } | null>(
    null,
  );
  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    resolvePlayerId(query, { signal: controller.signal }).then(
      (state) => {
        if (!controller.signal.aborted) setResolved({ query, state });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setResolved({ query, state: { kind: 'failed', error } });
      },
    );
    return () => controller.abort();
  }, [query]);
  if (!query) return { kind: 'none' };
  return resolved?.query === query ? resolved.state : { kind: 'resolving' };
}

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
  const servers =
    usePolledResource(lockedServerId ? null : 'events:servers', () => listServerRefs()).data ??
    NO_SERVERS;
  const serverNames = useMemo(() => new Map(servers.map((s) => [s.id, s.name])), [servers]);
  const [selected, setSelected] = useState<EventRecord | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const player = usePlayerId(filters.playerQuery);
  const playerId = player.kind === 'ref' ? player.ref : undefined;
  // Пока игрок не сведён к одному `players.id`, журнал не запрашивается — иначе показался бы весь.
  const listBlocked = player.kind !== 'none' && player.kind !== 'ref';
  // «Идентификатор» — колонка шума, по умолчанию скрыта в «Колонки ▾» (§2.D, P2-10); только вид.
  const [showId, setShowId] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportFailed, setExportFailed] = useState(false);

  /** NDJSON of the filtered window (`GET /events`, `Accept: application/x-ndjson`). */
  const exportJournal = useCallback(async () => {
    setExporting(true);
    setExportFailed(false);
    try {
      const {
        cursor: _cursor,
        limit: _limit,
        ...query
      } = eventsQuery(filters, {
        lockedServerId,
        playerId,
      });
      const blob = await exportEvents(query);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `events-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.ndjson`;
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      setExportFailed(true);
    } finally {
      setExporting(false);
    }
  }, [filters, lockedServerId, playerId]);

  // Live-refresh bookkeeping. A new first page cancels the pending refresh of the previous query.
  const liveRef = useRef({ inFlight: false, again: false, lastAt: 0 });
  const liveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Set when a live frame arrives while the first page is loading: that frame
  // may postdate the response, so the head is refetched once loading ends.
  const missedWhileLoadingRef = useRef(false);

  const fetchPage = useCallback(
    async (cursor: string | null) => {
      if (listBlocked) return { items: [] as EventRecord[], nextCursor: null };
      const page = await listEvents(
        eventsQuery(filters, { cursor, limit: PAGE_LIMIT, lockedServerId, playerId }),
      );
      return { items: [...page.items], nextCursor: page.next_cursor };
    },
    [filters, lockedServerId, playerId, listBlocked],
  );
  const list = useCursorList<EventRecord>({
    fetchPage,
    getId: eventKey,
    onFirstPageError: (error) => {
      setFailure(error);
      return true;
    },
    onRestart: () => {
      setFailure(null);
      missedWhileLoadingRef.current = false;
      // A refresh scheduled under the previous query would merge that query's
      // rows into the list this first page is about to replace.
      if (liveTimerRef.current) clearTimeout(liveTimerRef.current);
      liveTimerRef.current = null;
      liveRef.current = { inFlight: false, again: false, lastAt: 0 };
    },
  });
  const { items, setItems, loading, error, track, replaceList } = list;
  const loadFailure =
    player.kind === 'failed'
      ? classifyLoadFailure(player.error)
      : failure === null
        ? null
        : classifyLoadFailure(failure);
  const itemsRef = useRef(items);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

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
      const known = new Set(itemsRef.current.map(eventKey));
      let collected: EventRecord[] = [];
      let cursor: string | undefined;
      // Cursor after the last collected row: it resumes paging from there when
      // `collected` replaces the list.
      let tailCursor: string | null = null;
      let joinsKnownRows = false;
      let reachedEnd = false;
      for (let page = 0; page < MAX_CATCHUP_PAGES; page++) {
        const data = await listEvents(
          eventsQuery(filters, { limit: PAGE_LIMIT, cursor, lockedServerId, playerId }),
        ).catch(() => null);
        if (data === null) break;
        collected = collected.concat(data.items);
        tailCursor = data.next_cursor;
        if (data.items.some((event) => known.has(eventKey(event)))) {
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
      // Rows between the fetched prefix and the list's old head are missing
      // when the walk neither met a known row nor reached the end of the data
      // (the page budget ran out, or a page failed). Splicing would leave a
      // silent gap, so the fetched prefix replaces the list instead.
      const hasGap = collected.length > 0 && !joinsKnownRows && !reachedEnd;
      // A long-lived tab must not grow this list forever. The paging cursor points past the
      // loaded tail, so trimming the tail would lose rows; restart paging from the fetched prefix.
      const overflows = mergeById(collected, itemsRef.current, eventKey).length > ITEMS_CAP;
      if (hasGap || overflows) {
        replaceList(collected, tailCursor);
        return;
      }
      setItems((prev) => mergeById(collected, prev, eventKey));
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
  }, [filters, lockedServerId, playerId, track, replaceList, setItems]);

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
      if (listBlocked || !eventsBatchAffectsList(event.data, filters, lockedServerId)) return;
      if (loading) {
        missedWhileLoadingRef.current = true;
        return;
      }
      scheduleHeadRefresh();
    },
    [filters, listBlocked, loading, lockedServerId, scheduleHeadRefresh],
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

  const filtersApplied = hasActiveFilters(filters);

  const resetFilters = useCallback(() => {
    const { servers: _servers, ...rest } = defaultFilters();
    navigate(lockedServerId ? rest : defaultFilters());
  }, [navigate, lockedServerId]);

  const resetProps: ToolbarProps = filtersApplied
    ? { onReset: resetFilters, resetLabel: 'Сбросить фильтр' }
    : {};

  const filterPanel = (
    <FilterPanel
      filters={filters}
      servers={servers}
      lockedServerId={lockedServerId}
      onChange={navigate}
    />
  );

  return (
    <div className="space-y-4">
      {lockedServerId ? (
        <h2 className="text-[17px] font-semibold text-ink">Журнал событий</h2>
      ) : null}

      {player.kind === 'ambiguous' ? (
        <AmbiguousPlayer
          input={player.input}
          candidates={player.candidates}
          onPick={(id) => navigate({ playerQuery: String(id) })}
        />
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

      {exportFailed ? (
        <InlineBanner
          tone="crit"
          title="Не удалось выгрузить события"
          description="Выгрузка за выбранный период не удалась. Сузьте период или повторите."
        />
      ) : null}

      <Toolbar
        search={
          <SearchField
            value={filters.playerQuery}
            onCommit={(next) => navigate({ playerQuery: next.trim() })}
            label="Игрок (ник, SteamID64 или EOS ID)"
            placeholder="Ник, SteamID64 или EOS ID"
            clearLabel="Очистить поиск"
          />
        }
        filters={
          <>
            {/* §2.D: фильтры строкой в тулбаре вместо левой колонки; на телефоне — шторка. */}
            <div className="hidden flex-wrap items-center gap-2 lg:flex">
              <FilterBar
                filters={filters}
                servers={servers}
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
        summary={
          items.length > 0 ? `Загружено: ${items.length}${list.nextCursor ? '+' : ''}` : undefined
        }
        actions={
          <>
            <Button
              size="sm"
              variant="secondary"
              className="max-md:hidden"
              disabled={exporting || listBlocked}
              onClick={() => void exportJournal()}
            >
              {exporting ? 'Выгрузка…' : 'Экспорт NDJSON'}
            </Button>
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

      <div>
        <div className="min-w-0">
          {loadFailure ? (
            <LoadFailureState failure={loadFailure} subject="журнал событий" onRetry={list.retry} />
          ) : player.kind === 'ambiguous' ? null : player.kind === 'unknown' ? (
            <EmptyState
              variant="filtered"
              title="Игрок не найден"
              description={`Ни один игрок не подходит под «${player.input}» — ни по нику (включая прошлые), ни по SteamID64 или EOS ID.`}
              action={<Button onClick={() => navigate({ playerQuery: '' })}>Убрать игрока</Button>}
            />
          ) : (
            <Card padding="none">
              <EventList
                items={items}
                loading={loading || player.kind === 'resolving'}
                failed={error !== null}
                filtersApplied={filtersApplied}
                defaultWindow={filters.preset === '24h'}
                showServer={!lockedServerId}
                serverNames={serverNames}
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
                endLabel={
                  !loading && items.length > 0
                    ? filters.preset === '24h'
                      ? 'Это все события за последние 24 часа. Более ранние — через «Период».'
                      : 'Больше событий нет'
                    : undefined
                }
              />
            </Card>
          )}
        </div>
      </div>

      <FilterDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)}>
        {filterPanel}
      </FilterDrawer>

      <EnvelopeModal
        event={selected}
        serverName={selected ? (serverNames.get(selected.server_id) ?? null) : null}
        onClose={() => setSelected(null)}
      />
    </div>
  );
}

/** Ник подошёл нескольким игрокам: выбрать одного, а не показывать чужой журнал. */
function AmbiguousPlayer({
  input,
  candidates,
  onPick,
}: {
  input: string;
  candidates: readonly PlayerSummary[];
  onPick: (id: number) => void;
}) {
  return (
    <InlineBanner
      tone="info"
      title={`Под «${input}» подходят несколько игроков`}
      description="Выберите, чьи события показать. Если нужного нет — уточните ник или вставьте SteamID64."
      action={
        <div className="flex flex-wrap gap-1.5">
          {candidates.map((candidate) => (
            <Button key={candidate.id} size="sm" onClick={() => onPick(candidate.id)}>
              {playerLabel(candidate)}
            </Button>
          ))}
        </div>
      }
    />
  );
}
