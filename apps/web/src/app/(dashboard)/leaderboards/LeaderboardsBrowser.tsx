'use client';

import type { ServerListResponse } from '@squad/shared-types';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  LogSourceEmptyState,
  type LogSourceServer,
  scopeLogSources,
  toLogSourceServers,
} from '@/components/LogSourceNotice';
import {
  type BadgeTone,
  Button,
  Card,
  ChevronLeftIcon,
  ChevronRightIcon,
  EmptyState,
  IconButton,
  InlineBanner,
  PageContainer,
  PageHeader,
  Pagination,
  type PaginationLabels,
  SearchField,
  SegmentedControl,
  Select,
  SkeletonTable,
  SortableTh,
  type SortDirection,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
} from '@/components/ui';
import { apiFetch } from '@/lib/api';
import type { ServerOption } from '@/lib/list-filters';
import { useMediaQuery } from '@/lib/use-media-query';
import { useApiResource } from '@/lib/use-polled-resource';
import { useUrlFilters } from '@/lib/use-url-filters';
import {
  buildApiQuery,
  buildQueryString,
  type ColumnKey,
  canNavigatePeriod,
  currentPeriodStart,
  defaultSeasonPeriodStart,
  describeLeaderboardError,
  findSeason,
  formatCount,
  formatMetricValue,
  isFuturePeriod,
  isSeasonReadOnly,
  type LeaderboardBody,
  type LeaderboardFilters,
  type LeaderboardRow,
  type Metric,
  nextSort,
  PERIODS,
  type Period,
  pageInfoLabel,
  parseFilters,
  periodRangeLabel,
  type Season,
  seasonOptionLabel,
  seasonPeriodStart,
  seasonRangeLabel,
  shiftPeriodStart,
  sortSeasonsForSelector,
  visibleColumns,
} from './helpers';

interface SeasonsResponse {
  items: Season[];
}

const SORT_DIRECTION_TEXT: Record<SortDirection, string> = {
  asc: 'по возрастанию',
  desc: 'по убыванию',
};

export function LeaderboardsBrowser() {
  const { filters, navigate } = useUrlFilters(parseFilters, buildQueryString);

  const serversResource = useApiResource<ServerListResponse>('/api/v1/servers');
  const servers = useMemo<ServerOption[]>(() => {
    const items = serversResource.data?.items;
    if (!Array.isArray(items)) return [];
    return items.map((entry) => ({
      id: entry.id,
      display_name: entry.display_name,
      slug: entry.slug,
    }));
  }, [serversResource.data]);
  // The season list drives the period selector. A viewer without
  // panel access simply gets no seasons, which collapses the selector rather
  // than surfacing an error — the leaderboard itself already reports auth.
  const seasonsResource = useApiResource<SeasonsResponse>('/api/v1/seasons');
  const seasons = useMemo<Season[]>(
    () => (Array.isArray(seasonsResource.data?.items) ? seasonsResource.data.items : []),
    [seasonsResource.data],
  );
  const [data, setData] = useState<LeaderboardBody | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  /**
   * Номер последнего запроса лидерборда: «Повторить» ходит тем же путём, что и
   * обычная загрузка, а ответ на отменённый запрос в состояние не попадает.
   */
  const requestRef = useRef(0);

  const load = useCallback(() => {
    requestRef.current += 1;
    const requestId = requestRef.current;
    const current = () => requestRef.current === requestId;
    setLoading(true);
    setError(null);
    apiFetch<LeaderboardBody>(`/api/v1/leaderboards?${buildApiQuery(filters)}`)
      .then((body) => {
        if (current()) setData(body);
      })
      .catch((err: unknown) => {
        if (current()) {
          setError(describeLeaderboardError(err));
          setData(null);
        }
      })
      .finally(() => {
        if (current()) setLoading(false);
      });
  }, [filters]);

  useEffect(() => {
    load();
    return () => {
      requestRef.current += 1;
    };
  }, [load]);

  // The API always answers `combat_available: true` today; defaulting to `true` here avoids
  // flashing the «недоступны» banner before `data` has been set.
  const combatAvailable = data?.combat_available ?? true;
  const rows = Array.isArray(data?.rows) ? data.rows : [];
  // §2.D: «Буст» скрывается, если во всей выборке он нулевой (и сортировка не по нему).
  const boostEmpty =
    filters.metric !== 'boost' && rows.every((row) => !row.secondary.boost_seconds);
  const columns = useMemo(
    () =>
      visibleColumns(combatAvailable).filter((column) => !(boostEmpty && column.key === 'boost')),
    [combatAvailable, boostEmpty],
  );
  const totalRows = data?.total_rows ?? 0;
  const totalPages = Math.max(1, data?.total_pages ?? 1);
  const filtersApplied = filters.search !== '' || filters.serverId !== 'all';
  const logSourceServers = useMemo(
    () =>
      scopeLogSources(
        toLogSourceServers(serversResource.data?.items),
        filters.serverId === 'all' ? [] : [filters.serverId],
      ),
    [serversResource.data, filters.serverId],
  );

  const paginationLabels: PaginationLabels = {
    previous: 'Назад',
    next: 'Вперёд',
    page: (page, of) => pageInfoLabel(page, of, totalRows),
  };

  return (
    <PageContainer>
      <PageHeader
        title="Лидерборды"
        // До первого ответа — без «всего 0»: на загрузке только скелет (§1.6, ревью П5 W15).
        meta={
          data || error ? (
            <span>всего: {error && !data ? '—' : formatCount(totalRows)}</span>
          ) : undefined
        }
      />

      {/* §2.D: фильтры строкой над таблицей вместо левой колонки — таблица во всю ширину. */}
      <div className="space-y-3">
        <FilterRail
          filters={filters}
          servers={servers}
          seasons={seasons}
          resolvedSeasonStart={data?.period === 'season' ? data.period_start : ''}
          onChange={navigate}
        />

        <div className="min-w-0 space-y-3">
          {error ? (
            <InlineBanner
              tone="crit"
              title="Не удалось загрузить лидерборд"
              description={error}
              action={
                <Button size="sm" onClick={load}>
                  Повторить
                </Button>
              }
            />
          ) : null}

          {!combatAvailable ? (
            <InlineBanner
              tone="warn"
              title="Боевые метрики пока недоступны"
              description="Убийства, смерти, K/D и возрождения появятся после включения импортёра статистики. Пока эти колонки скрыты."
            />
          ) : null}

          <Card padding="none">
            <LeaderboardTable
              columns={columns}
              rows={rows}
              filters={filters}
              filtersApplied={filtersApplied}
              logSourceServers={logSourceServers}
              loading={loading}
              failed={error !== null}
              onSort={(column) => {
                const sort = nextSort(filters, column);
                if (sort) navigate(sort);
              }}
            />
          </Card>

          <div className="flex justify-end" hidden={!data}>
            <Pagination
              page={filters.page}
              pageCount={totalPages}
              onChange={(page) => navigate({ page })}
              labels={paginationLabels}
              allowJump
            />
          </div>
        </div>
      </div>
    </PageContainer>
  );
}

function FilterRail({
  filters,
  servers,
  seasons,
  resolvedSeasonStart,
  onChange,
}: {
  filters: LeaderboardFilters;
  servers: ServerOption[];
  seasons: Season[];
  resolvedSeasonStart: string;
  onChange: (partial: Partial<LeaderboardFilters>) => void;
}) {
  return (
    <search aria-label="Фильтры лидерборда">
      <Card className="flex flex-wrap items-center gap-2">
        <div className="min-w-56 flex-1">
          <SearchField
            value={filters.search}
            onCommit={(value) => onChange({ search: value.trim(), page: 1 })}
            label="Поиск по лидерборду"
            placeholder="Ник, SteamID64 или EOS ID…"
            clearLabel="Очистить поиск"
          />
        </div>

        <div className="w-full sm:w-48">
          <Select
            aria-label="Сервер"
            value={filters.serverId}
            onChange={(event) => onChange({ serverId: event.target.value, page: 1 })}
          >
            <option value="all">Все серверы</option>
            {servers.map((server) => (
              <option key={server.id} value={server.id}>
                {server.display_name ?? server.slug ?? server.id.slice(0, 8)}
              </option>
            ))}
          </Select>
        </div>

        <PeriodPicker
          filters={filters}
          seasons={seasons}
          resolvedSeasonStart={resolvedSeasonStart}
          onChange={onChange}
        />
      </Card>
    </search>
  );
}

function PeriodPicker({
  filters,
  seasons,
  resolvedSeasonStart,
  onChange,
}: {
  filters: LeaderboardFilters;
  seasons: Season[];
  /** `period_start` the API resolved to the active season when the URL has no `start`. */
  resolvedSeasonStart: string;
  onChange: (partial: Partial<LeaderboardFilters>) => void;
}) {
  const navigable = canNavigatePeriod(filters.period);
  const atLatest = isFuturePeriod(filters.period, filters.periodStart);
  const seasonMode = filters.period === 'season';
  const orderedSeasons = useMemo(() => sortSeasonsForSelector(seasons), [seasons]);
  const seasonStart = filters.periodStart || resolvedSeasonStart;
  const selectedSeason = seasonMode ? findSeason(seasons, seasonStart) : null;

  function selectPeriod(period: Period) {
    if (period === 'season') {
      onChange({ period, periodStart: defaultSeasonPeriodStart(seasons), page: 1 });
      return;
    }
    onChange({
      period,
      periodStart: canNavigatePeriod(period) ? currentPeriodStart(period) : '',
      page: 1,
    });
  }

  return (
    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
      {/* На телефоне пять сегментов шире экрана — ряд прокручивается, а не вылезает за карточку. */}
      <div className="max-w-full overflow-x-auto">
        <SegmentedControl
          ariaLabel="Период"
          value={filters.period}
          onChange={(value) => selectPeriod(value as Period)}
          items={PERIODS.map((period) => ({ value: period.value, label: period.label }))}
        />
      </div>

      {seasonMode ? (
        orderedSeasons.length === 0 ? (
          <p className="text-xs text-ink-3">Сезоны не заданы.</p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Select
              className="w-56"
              aria-label="Сезон"
              value={seasonStart}
              onChange={(event) => onChange({ periodStart: event.target.value, page: 1 })}
            >
              {orderedSeasons.map((season) => (
                <option key={season.id} value={seasonPeriodStart(season)}>
                  {seasonOptionLabel(season)}
                </option>
              ))}
            </Select>
            {selectedSeason ? (
              <p className="text-xs text-ink-3">
                {seasonRangeLabel(selectedSeason)}
                {isSeasonReadOnly(selectedSeason) ? <span> · только просмотр</span> : null}
              </p>
            ) : null}
          </div>
        )
      ) : null}

      {navigable ? (
        <div className="flex items-center gap-1">
          <IconButton
            label="Предыдущий период"
            icon={<ChevronLeftIcon />}
            onClick={() =>
              onChange({
                periodStart: shiftPeriodStart(filters.period, filters.periodStart, -1),
                page: 1,
              })
            }
          />
          <span className="min-w-32 whitespace-nowrap text-center text-xs text-ink-2">
            {periodRangeLabel(filters.period, filters.periodStart)}
          </span>
          <IconButton
            label="Следующий период"
            icon={<ChevronRightIcon />}
            onClick={() =>
              onChange({
                periodStart: shiftPeriodStart(filters.period, filters.periodStart, 1),
                page: 1,
              })
            }
            disabled={atLatest}
          />
        </div>
      ) : null}
    </div>
  );
}

function LeaderboardTable({
  columns,
  rows,
  filters,
  filtersApplied,
  logSourceServers,
  loading,
  failed,
  onSort,
}: {
  columns: ReturnType<typeof visibleColumns>;
  rows: LeaderboardRow[];
  filters: LeaderboardFilters;
  filtersApplied: boolean;
  /** External servers the leaderboard covers; one whose SquadGame.log feed is down explains an empty board. */
  logSourceServers: readonly LogSourceServer[];
  loading: boolean;
  /** The last request failed: an empty table then means «unknown», not «no data». */
  failed: boolean;
  onSort: (column: ColumnKey) => void;
}) {
  const phone = useMediaQuery('(max-width: 767px)', false);
  if (loading && rows.length === 0) {
    return (
      <div className="p-3">
        <SkeletonTable rows={10} cols={columns.length} label="Загрузка лидерборда" />
      </div>
    );
  }
  if (!loading && rows.length === 0 && failed) {
    return (
      <p className="p-4 text-xs text-ink-3">Данные недоступны — см. сообщение об ошибке выше.</p>
    );
  }
  if (!loading && rows.length === 0) {
    const noPlayers = (
      <EmptyState
        variant={filtersApplied ? 'filtered' : 'initial'}
        title={filtersApplied ? 'Нет совпадений.' : 'Нет данных за выбранный период.'}
        description={
          filtersApplied
            ? 'Ни один игрок не подходит под запрос и выбранный сервер.'
            : 'За этот период панель не записала ни одного игрока.'
        }
      />
    );
    // A name search that finds nobody says nothing about the log feed; a server filter does.
    return filters.search === '' ? (
      <LogSourceEmptyState servers={logSourceServers} fallback={noPlayers} />
    ) : (
      noPlayers
    );
  }

  if (phone) {
    // §2.D mobile: карточки «#1 · ник» и под ником онлайн, K/D и метрика сортировки.
    const hasKd = columns.some((column) => column.key === 'kd');
    const extra = filters.metric !== 'online' && filters.metric !== 'kd' ? filters.metric : null;
    const extraLabel = extra ? columns.find((column) => column.metric === extra)?.label : null;
    return (
      <ol aria-label="Лидерборд" className="divide-y divide-line">
        {rows.map((row) => (
          // Карточка нажимается целиком: ссылка-ник растянута на неё через `::after` (§1.7, ревью П5 B2).
          <li key={row.player_id} className="relative flex min-h-14 items-center gap-3 px-3 py-2.5">
            <span
              className={
                row.rank <= 3
                  ? 'inline-grid size-7 shrink-0 place-items-center rounded-ctl border border-line bg-raised text-xs font-medium tabular-nums text-ink'
                  : 'inline-grid size-7 shrink-0 place-items-center text-xs tabular-nums text-ink-3'
              }
              title={`Место ${row.rank}`}
            >
              {row.rank}
            </span>
            <span className="min-w-0 flex-1">
              <Link
                href={`/all-players/${row.player_id}`}
                className="block truncate text-[13px] font-medium text-accent no-underline after:absolute after:inset-0 after:content-[''] hover:brightness-110"
              >
                {row.current_name}
              </Link>
              <span className="block text-xs tabular-nums text-ink-3">
                {formatMetricValue('online', metricValue(row, 'online'))}
                {hasKd ? ` · K/D ${formatMetricValue('kd', metricValue(row, 'kd'))}` : ''}
                {extra && extraLabel
                  ? ` · ${extraLabel} ${formatMetricValue(extra, metricValue(row, extra))}`
                  : ''}
              </span>
            </span>
          </li>
        ))}
      </ol>
    );
  }

  return (
    <Table ariaLabel="Лидерборд" className="min-w-[720px]">
      <TableHead>
        <tr>
          {columns.map((column) =>
            column.metric ? (
              <SortableTh
                key={column.key}
                sortKey={column.key}
                activeKey={column.metric === filters.metric ? column.key : null}
                direction={filters.order}
                onSort={(key) => onSort(key as ColumnKey)}
                label={column.label}
                directionText={SORT_DIRECTION_TEXT}
                align={column.align === 'left' ? 'left' : 'right'}
                title={column.tooltip}
              />
            ) : (
              <Th
                key={column.key}
                align={column.align === 'left' ? 'left' : 'right'}
                title={column.tooltip}
              >
                {column.label}
              </Th>
            ),
          )}
        </tr>
      </TableHead>
      <TableBody>
        {rows.map((row) => {
          const rankTone = row.rank <= 3 ? ('neutral' as const) : null;
          return (
            <TableRow key={row.player_id} interactive>
              {columns.map((column) => (
                <Td
                  key={column.key}
                  align={column.align === 'left' ? 'left' : undefined}
                  numeric={column.align !== 'left'}
                >
                  <CellContent column={column.key} row={row} rankTone={rankTone} />
                </Td>
              ))}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

function CellContent({
  column,
  row,
  rankTone,
}: {
  column: ColumnKey;
  row: LeaderboardRow;
  rankTone: BadgeTone | null;
}) {
  if (column === 'rank') {
    if (rankTone) {
      // §2.D: топ-3 — номер в raised-квадрате, без цвета состояния.
      return (
        <span
          className="inline-grid size-6 place-items-center rounded-ctl border border-line bg-raised text-xs font-medium tabular-nums text-ink"
          title={`Место ${row.rank}`}
        >
          {row.rank}
        </span>
      );
    }
    return <span className="text-xs text-ink-3">{row.rank}</span>;
  }
  if (column === 'player') {
    return (
      <Link
        href={`/all-players/${row.player_id}`}
        className="whitespace-nowrap font-medium text-accent no-underline hover:brightness-110"
      >
        {row.current_name}
      </Link>
    );
  }
  const metric = column as Metric;
  const value = metricValue(row, metric);
  return <span className="text-xs">{formatMetricValue(metric, value)}</span>;
}

function metricValue(row: LeaderboardRow, metric: Metric): number {
  switch (metric) {
    case 'online':
      return row.secondary.online_seconds;
    case 'seeding':
      return row.secondary.seeding_seconds;
    case 'kills':
      return row.secondary.kills;
    case 'deaths':
      return row.secondary.deaths;
    case 'kd':
      return row.secondary.kd;
    case 'revives':
      return row.secondary.revives;
    case 'teamkills':
      return row.secondary.teamkills;
    case 'boost':
      return row.secondary.boost_seconds ?? 0;
    default: {
      // Exhaustive: an unhandled metric must not fall back to `row.metric_value`, the value of
      // whichever metric the table is sorted by, shown under an unrelated column's label.
      const exhaustive: never = metric;
      throw new Error(`Unhandled leaderboard metric: ${String(exhaustive)}`);
    }
  }
}
