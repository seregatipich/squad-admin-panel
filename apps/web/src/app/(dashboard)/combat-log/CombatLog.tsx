'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FilterDrawer, LoadMoreFooter } from '@/components/ListControls';
import { Button, Card, Checkbox, InlineBanner, SegmentedControl, Toolbar } from '@/components/ui';
import { apiFetch } from '@/lib/api';
import type { ServerOption } from '@/lib/list-filters';
import type { LiveEvent } from '@/lib/live-bus';
import { useCursorList } from '@/lib/use-cursor-list';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { useApiResource } from '@/lib/use-polled-resource';
import { FilterPanel } from './CombatFilterPanel';
import { CombatTable } from './CombatTable';
import {
  buildExportApiQuery,
  buildListApiQuery,
  buildQueryString,
  COMBAT_FACETS,
  type CombatApiRow,
  type CombatFilters,
  type CombatListResponse,
  combatEventToRow,
  defaultFilters,
  facetLabel,
  hasActiveFilters,
  liveFeedBlockedByFilters,
  matchesLiveFilters,
  PAGE_LIMIT,
  parseFilters,
  prependLiveRow,
  type SortDir,
  showsDamageColumn,
  sortRowsByDamage,
} from './helpers';

interface ServersResponse {
  items: ServerOption[];
}

const NO_SERVERS: ServerOption[] = [];

const combatRowId = (row: CombatApiRow) => row.id;

/**
 * Минимальный промежуток между добавлениями живых строк в таблицу: в бою
 * события идут десятками в секунду, а каждое добавление пересортировывает
 * до LIVE_CAP строк.
 */
const LIVE_FLUSH_MS = 1000;

/*
 * Ссылка на выгрузку остаётся обычным `<a>`, а не `ButtonLink`: `next/link`
 * перехватывает клик и уводит в клиентскую навигацию, из-за чего файл не
 * скачивается. Классы повторяют вторичную кнопку размера `md` (§6).
 */
const DOWNLOAD_LINK_CLASS =
  'inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-ctl border border-line bg-raised px-3 text-xs font-medium text-ink no-underline transition-colors duration-150 hover:bg-line-2';

/**
 * Боевой лог: список событий боя с фильтрами и живым дополнением сверху.
 *
 * Собственного `<h1>` компонент не рендерит. Он встроен в две страницы —
 * `/combat-log` и `/servers/[id]/combat-log`, — и на второй заголовок страницы
 * принадлежит layout раздела сервера. Второй `<h1>` лишил бы экранный диктор
 * единственной опоры, по которой оператор понимает, где он оказался (§1).
 *
 * @param lockedServerId Ограничивает лог одним сервером и убирает его фильтр.
 */
export function CombatLog({ lockedServerId }: { lockedServerId?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const filters = useMemo(() => parseFilters(searchParams), [searchParams]);

  /**
   * Live rows prepended via the `combat.event` live-bus subscription, kept in
   * their own array separate from the paginated `rows` history. Capping this
   * array on its own (instead of slicing the merged list) means an unattended
   * Live view never drops history rows the loaded page's `nextCursor` still
   * expects to find — see COMBAT-529.
   */
  const [liveRows, setLiveRows] = useState<CombatApiRow[]>([]);
  const [approxTotal, setApproxTotal] = useState<number | null>(null);
  const serversResource = useApiResource<ServersResponse>('/api/v1/servers', {
    enabled: !lockedServerId,
  });
  const servers = serversResource.data?.items ?? NO_SERVERS;
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [damageSort, setDamageSort] = useState<SortDir>('desc');
  const [liveEnabled, setLiveEnabled] = useState(false);
  const pendingLiveRowsRef = useRef<CombatApiRow[]>([]);

  const damageVisible = showsDamageColumn(filters.facet);
  // The API orders the whole result set by damage, so the header sorts the
  // true top rather than only the pages loaded so far; live rows are merged in
  // client-side below.
  const serverDamageSort = damageVisible ? damageSort : undefined;

  const serverNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const server of servers) {
      map.set(server.id, server.display_name ?? server.slug ?? server.id.slice(0, 8));
    }
    return map;
  }, [servers]);

  const navigate = useCallback(
    (partial: Partial<CombatFilters>) => {
      const next: CombatFilters = { ...filters, ...partial };
      const qs = buildQueryString(next);
      router.replace(qs ? `${pathname}?${qs}` : pathname);
    },
    [filters, pathname, router],
  );

  const fetchPage = useCallback(
    async (cursor: string | null) => {
      const body = await apiFetch<Partial<CombatListResponse>>(
        `/api/v1/combat-events?${buildListApiQuery(filters, { cursor, limit: PAGE_LIMIT, lockedServerId, damageSort: serverDamageSort })}`,
      );
      if (!Array.isArray(body.rows)) throw new Error('Некорректный ответ сервера');
      return {
        items: body.rows,
        nextCursor: body.nextCursor ?? null,
        approxTotal: body.approxTotal ?? null,
      };
    },
    [filters, lockedServerId, serverDamageSort],
  );
  const list = useCursorList({
    fetchPage,
    getId: combatRowId,
    onRestart: () => {
      pendingLiveRowsRef.current = [];
      setApproxTotal(null);
      setLiveRows((prev) => (prev.length === 0 ? prev : []));
    },
    onFirstPage: (page) => {
      setLiveRows([]);
      setApproxTotal(page.approxTotal);
    },
  });
  const { items: rows, loading, error } = list;

  // Live rows are buffered and flushed at most once per LIVE_FLUSH_MS (the
  // first row after a quiet period goes through at once). The handler reads
  // the filters through a ref so its identity stays fixed: re-subscribing on
  // every filter change would make the server replay its buffered frames again.
  const liveContextRef = useRef({ filters, lockedServerId });
  useEffect(() => {
    liveContextRef.current = { filters, lockedServerId };
  }, [filters, lockedServerId]);
  const liveFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushLiveRows = useCallback(() => {
    liveFlushTimerRef.current = null;
    const batch = pendingLiveRowsRef.current;
    if (batch.length === 0) return;
    pendingLiveRowsRef.current = [];
    setLiveRows((prev) => batch.reduce((acc, row) => prependLiveRow(acc, row), prev));
    liveFlushTimerRef.current = setTimeout(flushLiveRows, LIVE_FLUSH_MS);
  }, []);
  const onCombat = useCallback(
    (event: Extract<LiveEvent, { type: 'combat.event' }>) => {
      const row = combatEventToRow(event.data);
      const context = liveContextRef.current;
      if (!matchesLiveFilters(row, context.filters, context.lockedServerId)) return;
      pendingLiveRowsRef.current.push(row);
      if (!liveFlushTimerRef.current) flushLiveRows();
    },
    [flushLiveRows],
  );
  // Subscribing declares interest to the server, which replays up to 100
  // buffered frames on subscribe: stay unsubscribed until «Живая лента» is on.
  useLiveSubscription('combat.event', onCombat, liveEnabled);
  useEffect(() => {
    if (!liveEnabled) pendingLiveRowsRef.current = [];
  }, [liveEnabled]);
  useEffect(
    () => () => {
      if (liveFlushTimerRef.current) clearTimeout(liveFlushTimerRef.current);
      liveFlushTimerRef.current = null;
    },
    [],
  );

  const combinedRows = useMemo(() => [...liveRows, ...rows], [liveRows, rows]);

  const displayRows = useMemo(
    () => (damageVisible ? sortRowsByDamage(combinedRows, damageSort) : combinedRows),
    [combinedRows, damageVisible, damageSort],
  );

  const exportHref = `/api/v1/combat-events/export?${buildExportApiQuery(filters, { lockedServerId })}`;
  const resetFilters = useCallback(() => navigate(defaultFilters()), [navigate]);

  return (
    <div className="space-y-4">
      <Toolbar
        filters={
          <>
            <SegmentedControl
              ariaLabel="Тип боевых событий"
              items={COMBAT_FACETS.map((facet) => ({ value: facet, label: facetLabel(facet) }))}
              value={filters.facet}
              onChange={(facet) => navigate({ facet: facet as CombatFilters['facet'] })}
            />
            <Checkbox
              label="Живая лента"
              checked={liveEnabled}
              onChange={(event) => setLiveEnabled(event.target.checked)}
            />
          </>
        }
        summary={
          approxTotal !== null
            ? `≈ ${approxTotal.toLocaleString('ru-RU')}`
            : loading
              ? '≈ …'
              : 'Всего: неизвестно'
        }
        actions={
          <>
            <a href={exportHref} className={DOWNLOAD_LINK_CLASS}>
              Экспорт CSV
            </a>
            <Button className="lg:hidden" onClick={() => setDrawerOpen(true)}>
              Фильтры
            </Button>
          </>
        }
      />

      {error ? (
        <InlineBanner
          tone="crit"
          title="Не удалось загрузить боевой лог"
          description={error}
          action={
            <Button size="sm" onClick={list.retry}>
              Повторить
            </Button>
          }
        />
      ) : null}

      {liveEnabled && liveFeedBlockedByFilters(filters) ? (
        <InlineBanner
          tone="warn"
          title="Живая лента не показывает новые события"
          description="Фильтры по оружию и по имени игрока без выбора из списка нельзя применить к живым событиям — они появятся только после обновления страницы."
        />
      ) : null}

      <div className="flex gap-6">
        <aside className="hidden w-64 shrink-0 lg:block">
          <Card>
            <FilterPanel
              filters={filters}
              servers={servers}
              lockedServerId={lockedServerId}
              onChange={navigate}
              onReset={resetFilters}
            />
          </Card>
        </aside>

        <div className="min-w-0 flex-1 space-y-3">
          <CombatTable
            rows={displayRows}
            loading={loading}
            failed={error !== null}
            filtersApplied={hasActiveFilters(filters)}
            onReset={resetFilters}
            showServer={!lockedServerId}
            serverNames={serverNames}
            damageVisible={damageVisible}
            damageSort={damageSort}
            onToggleDamageSort={() => setDamageSort((prev) => (prev === 'desc' ? 'asc' : 'desc'))}
          />

          <div ref={list.sentinelRef} />

          <LoadMoreFooter
            hasMore={list.nextCursor !== null}
            loadingMore={list.loadingMore}
            onLoadMore={list.requestMore}
            endLabel={!loading && displayRows.length > 0 ? 'Больше событий нет' : undefined}
          />
        </div>
      </div>

      <FilterDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)}>
        <FilterPanel
          filters={filters}
          servers={servers}
          lockedServerId={lockedServerId}
          onChange={navigate}
          onReset={resetFilters}
        />
      </FilterDrawer>
    </div>
  );
}
