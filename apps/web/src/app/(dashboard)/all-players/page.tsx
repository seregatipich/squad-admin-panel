'use client';
import type { Player, PlayersResponse } from '@squad/shared-types';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useId, useMemo, useState } from 'react';
import { PlayerIdentityCell, PlayerIdLine } from '@/components/PlayerIdentityCell';
import { PlayerMarkBadge } from '@/components/PlayerMarkBadge';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/shadcn/dropdown-menu';
import { ListCard, ResponsiveList } from '@/components/templates';
import {
  Button,
  Card,
  Checkbox,
  DateTime,
  EmptyState,
  InlineBanner,
  PageContainer,
  PageHeader,
  Pagination,
  SearchField,
  Select,
  Skeleton,
  SkeletonTable,
  SortableTh,
  type SortDirection,
  StatusDot,
  Table,
  TableBody,
  TableHead,
  TableRow,
  type TableRowTone,
  Td,
  Th,
  Toolbar,
} from '@/components/ui';
import { ChevronDownIcon } from '@/components/ui/icons';
import { describeLoadError } from '@/lib/load-error';
import { highestSeverityTone, type MarkTone, type MarkTypeMini } from '@/lib/marks';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { useApiResource } from '@/lib/use-polled-resource';
import { fmtDuration } from './[id]/presence';
import {
  buildPlayersListQuery,
  buildPlayersViewQuery,
  nextSortState,
  PLAYERS_PAGE_SIZE,
  PLAYERS_PAGE_SIZES,
  type PlayerSortKey,
  type PlayerSortState,
  parsePlayersViewParams,
} from './helpers';

type OnlineSort = 'none' | 'online' | 'offline';

const POLL_MS = 8000;
/**
 * Fallback online heuristic until the open-session status has loaded. worker-rcon refreshes
 * `last_seen_at` only every 5 minutes (`PLAYER_LAST_SEEN_REFRESH_MS`), so the window must outlast that.
 */
const ONLINE_WINDOW_MS = 6 * 60_000;

/**
 * Метка игрока подкрашивает строку; цвет — лишь ускоритель просмотра, смысл несёт бейдж в
 * колонке ника, поэтому у `neutral` ничего не теряется.
 */
const ROW_TONE: Record<MarkTone, TableRowTone> = {
  red: 'crit',
  amber: 'warn',
  neutral: 'default',
};

/** Как читается направление сортировки колонок с обычными значениями. */
const SORT_DIRECTION_TEXT: Record<SortDirection, string> = {
  asc: 'по возрастанию',
  desc: 'по убыванию',
};

/**
 * У колонки состояния «возрастание» бессмысленно (сортируют по тому, кто на сервере),
 * поэтому направление названо словами.
 */
const ONLINE_DIRECTION_TEXT: Record<SortDirection, string> = {
  desc: 'сначала онлайн',
  asc: 'сначала офлайн',
};

/** Колонка состояния сортируется тремя состояниями, `SortableTh` — двумя. */
const ONLINE_SORT_DIRECTION: Record<Exclude<OnlineSort, 'none'>, SortDirection> = {
  online: 'desc',
  offline: 'asc',
};

/**
 * «Все игроки». Страница, сортировка и фильтры живут в адресной строке, поэтому «назад» из
 * карточки игрока открывает тот же срез.
 */
export default function PlayersPage() {
  return (
    <Suspense
      fallback={
        <PageContainer>
          <Skeleton variant="text" width="10rem" label="Загрузка списка игроков" />
        </PageContainer>
      }
    >
      <PlayersList />
    </Suspense>
  );
}

function PlayersList() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [initialView] = useState(() => parsePlayersViewParams(searchParams));
  const [q, setQ] = useState(initialView.q);
  const [onlyOnline, setOnlyOnline] = useState(initialView.onlyOnline);
  const [sortOnline, setSortOnline] = useState<OnlineSort>('none');
  const [sortState, setSortState] = useState<PlayerSortState>(initialView.sort);
  const [onlyNew, setOnlyNew] = useState(initialView.onlyNew);
  const [page, setPage] = useState(initialView.page);
  // «На странице»: только явный выбор меняет запрос; по умолчанию — прежние 200 без `limit`.
  const [pageSize, setPageSize] = useState<number>(PLAYERS_PAGE_SIZE);
  const pageSizeId = useId();
  // EOS ID — в «Колонки ▾», по умолчанию скрыт: он есть в подсказке у строки SteamID (§1.3, W8).
  const [showEos, setShowEos] = useState(false);

  useEffect(() => {
    const viewQuery = buildPlayersViewQuery({ sort: sortState, onlyNew, onlyOnline, page, q });
    router.replace(viewQuery ? `${pathname}?${viewQuery}` : pathname, { scroll: false });
  }, [router, pathname, sortState, onlyNew, onlyOnline, page, q]);

  const listQuery = buildPlayersListQuery(sortState, onlyNew, page, q, pageSize);
  const players = useApiResource<PlayersResponse>(`/api/v1/players?${listQuery}`, {
    intervalMs: POLL_MS,
  });
  const online = useApiResource<{ online_player_ids: string[] }>('/api/v1/players/online-status', {
    intervalMs: POLL_MS,
  });
  // The mark summary is loaded once and kept current by the mark.changed live subscription.
  const marks = useApiResource<{
    items: Array<{ player_id: string; marks: MarkTypeMini[] }>;
  }>('/api/v1/marks/active-summary');

  // The hook drops its data when the query changes; keeping the previous page on screen avoids a skeleton flash per keystroke.
  const [lastData, setLastData] = useState<PlayersResponse | null>(null);
  useEffect(() => {
    if (players.data) setLastData(players.data);
  }, [players.data]);
  const err = players.error ? describeLoadError(players.error) : null;
  // Rows of the previous query must not pass for the answer to the current one.
  const data = err ? null : lastData;

  const markSummary = useMemo(() => {
    const next: Record<string, MarkTypeMini[]> = {};
    for (const item of marks.data?.items ?? []) next[item.player_id] = item.marks;
    return next;
  }, [marks.data]);

  const onlineLoaded = online.data !== undefined;
  const onlineIds = useMemo(() => new Set(online.data?.online_player_ids), [online.data]);

  const refreshAll = () => {
    void players.refresh();
    void online.refresh();
  };

  const pageCount = data ? Math.max(1, Math.ceil(data.total / pageSize)) : 1;

  const refreshMarks = marks.refresh;
  const onMarkChanged = useCallback(() => {
    void refreshMarks();
  }, [refreshMarks]);
  useLiveSubscription('mark.changed', onMarkChanged);

  const isOnline = useCallback(
    (p: Player) =>
      onlineLoaded
        ? onlineIds.has(p.id)
        : Date.now() - new Date(p.last_seen_at).getTime() <= ONLINE_WINDOW_MS,
    [onlineLoaded, onlineIds],
  );

  const rows = useMemo(() => {
    if (!data) return [];
    // The search text is applied server-side via `q`, so items are exactly the server's matches
    // (including name-history matches). Only "онлайн на этой странице" and the online/offline sort
    // stay client-side: the API has no online filter.
    const filtered = onlyOnline ? data.items.filter((p) => isOnline(p)) : data.items;
    if (sortOnline === 'none') return filtered;
    const onlineFirst = sortOnline === 'online';
    return [...filtered].sort((a, b) => {
      const ao = isOnline(a) ? 1 : 0;
      const bo = isOnline(b) ? 1 : 0;
      if (ao === bo) return 0;
      return onlineFirst ? bo - ao : ao - bo;
    });
  }, [data, onlyOnline, sortOnline, isOnline]);

  // Counts every online player the panel knows about, not just the current (possibly filtered) page.
  const onlineCount = onlineLoaded
    ? onlineIds.size
    : (data?.items.filter((p) => isOnline(p)).length ?? 0);

  const toggleSort = useCallback(() => {
    setSortOnline((s) => (s === 'none' ? 'online' : s === 'online' ? 'offline' : 'none'));
  }, []);

  const onSort = useCallback((column: string) => {
    setSortState((s) => nextSortState(s, column as PlayerSortKey));
    setPage(1);
  }, []);

  const filtersApplied = q.trim() !== '' || onlyOnline || onlyNew;

  return (
    <PageContainer>
      <PageHeader
        title="Все игроки"
        meta={
          <>
            <span>всего: {data?.total ?? 0}</span>
            <span>онлайн сейчас: {onlineCount}</span>
          </>
        }
      />

      {err ? (
        <InlineBanner
          tone="crit"
          title="Не удалось загрузить список игроков"
          description={err}
          action={
            <Button size="sm" onClick={refreshAll}>
              Повторить
            </Button>
          }
        />
      ) : null}

      <Toolbar
        search={
          <SearchField
            value={q}
            onCommit={(value) => {
              setQ(value);
              setPage(1);
            }}
            label="Поиск по игрокам"
            placeholder="Поиск по нику, SteamID или EOS ID…"
            clearLabel="Очистить поиск"
          />
        }
        filters={
          <>
            <Checkbox
              label="онлайн на этой странице"
              checked={onlyOnline}
              onChange={(e) => setOnlyOnline(e.target.checked)}
            />
            <Checkbox
              label="новые (<7 дней)"
              checked={onlyNew}
              onChange={(e) => {
                setOnlyNew(e.target.checked);
                setPage(1);
              }}
            />
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button size="sm" variant="secondary" />}>
                Колонки
                <ChevronDownIcon aria-hidden className="size-3.5" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-44">
                <DropdownMenuCheckboxItem
                  checked={showEos}
                  onCheckedChange={(checked) => setShowEos(checked === true)}
                >
                  EOS ID
                </DropdownMenuCheckboxItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
        summary={
          data
            ? `показано: ${rows.length}${onlyOnline ? ` из ${data.items.length} на странице` : ''}`
            : undefined
        }
      />

      <Card padding="none">
        {data === null ? (
          err ? null : (
            <div className="p-3">
              <SkeletonTable rows={8} cols={6} label="Загрузка списка игроков" />
            </div>
          )
        ) : rows.length === 0 ? (
          <EmptyState
            variant={filtersApplied ? 'filtered' : 'initial'}
            title={filtersApplied ? 'Нет совпадений.' : 'Пока никто не подключался'}
            description={
              filtersApplied
                ? onlyOnline
                  ? 'Ни один игрок этой страницы не подходит под запрос и включённые фильтры. Фильтр «онлайн на этой странице» не смотрит на другие страницы.'
                  : 'Ни один игрок не подходит под запрос и включённые фильтры.'
                : 'Ни один игрок ещё не подключался. Запустите сервер и подключитесь в Squad-клиенте.'
            }
          />
        ) : (
          <ResponsiveList
            label="Все игроки"
            framed={false}
            items={rows}
            getKey={(p) => p.id}
            table={
              <Table ariaLabel="Все игроки">
                <TableHead>
                  <tr>
                    <SortableTh
                      sortKey="online"
                      activeKey={sortOnline === 'none' ? null : 'online'}
                      direction={sortOnline === 'none' ? 'desc' : ONLINE_SORT_DIRECTION[sortOnline]}
                      onSort={toggleSort}
                      label="Статус"
                      directionText={ONLINE_DIRECTION_TEXT}
                    />
                    <SortableTh
                      sortKey="nickname"
                      activeKey={sortState.key}
                      direction={sortState.dir}
                      onSort={onSort}
                      label="Ник"
                      directionText={SORT_DIRECTION_TEXT}
                    />
                    {showEos ? <Th>EOS ID</Th> : null}
                    <SortableTh
                      sortKey="total_time"
                      activeKey={sortState.key}
                      direction={sortState.dir}
                      onSort={onSort}
                      label="Наиграно"
                      directionText={SORT_DIRECTION_TEXT}
                      align="right"
                    />
                    <SortableTh
                      sortKey="created"
                      activeKey={sortState.key}
                      direction={sortState.dir}
                      onSort={onSort}
                      label="Создан"
                      directionText={SORT_DIRECTION_TEXT}
                    />
                    <SortableTh
                      sortKey="last_seen"
                      activeKey={sortState.key}
                      direction={sortState.dir}
                      onSort={onSort}
                      label="Был(а)"
                      directionText={SORT_DIRECTION_TEXT}
                    />
                  </tr>
                </TableHead>
                <TableBody>
                  {rows.map((p) => {
                    const online = isOnline(p);
                    const playerMarks = markSummary[p.id] ?? [];
                    const markTone = highestSeverityTone(playerMarks);
                    return (
                      <TableRow
                        key={p.id}
                        interactive
                        tone={markTone ? ROW_TONE[markTone] : 'default'}
                      >
                        <Td>
                          <StatusDot
                            state={online ? 'good' : 'idle'}
                            label={online ? 'онлайн' : 'офлайн'}
                          />
                        </Td>
                        <Td>
                          <PlayerIdentityCell
                            name={p.canonical_name}
                            href={`/all-players/${p.id}`}
                            nameClassName="font-medium text-accent no-underline hover:brightness-110"
                            playerId={p.steam_id64}
                            eosId={p.eos_id}
                            playerIdHref={
                              p.steam_id64
                                ? `https://steamcommunity.com/profiles/${p.steam_id64}`
                                : undefined
                            }
                            extra={<PlayerMarkBadge marks={playerMarks} />}
                          />
                          {p.steam_id64 ? null : (
                            // Нет SteamID64 — строка ID всё равно на месте, с прочерком.
                            <span
                              className="block font-mono text-[11px] text-ink-4"
                              title="SteamID64 неизвестен"
                            >
                              —
                            </span>
                          )}
                        </Td>
                        {showEos ? (
                          <Td className="font-mono text-2xs text-ink-3">{p.eos_id ?? '—'}</Td>
                        ) : null}
                        <Td numeric className="font-mono text-xs">
                          {fmtDuration(p.total_time_played_seconds)}
                        </Td>
                        <Td className="text-xs text-ink-3">
                          <DateTime value={p.first_seen_at} />
                        </Td>
                        <Td className="text-xs text-ink-3">
                          {online ? (
                            <span className="text-good">сейчас на сервере</span>
                          ) : (
                            <DateTime value={p.last_seen_at} />
                          )}
                        </Td>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            }
            renderCard={(p) => {
              const online = isOnline(p);
              return (
                <ListCard
                  title={p.canonical_name}
                  href={`/all-players/${p.id}`}
                  status={
                    <span className="inline-flex items-center gap-2">
                      <StatusDot
                        state={online ? 'good' : 'idle'}
                        label={online ? 'онлайн' : 'офлайн'}
                        hideLabel
                      />
                      <PlayerMarkBadge marks={markSummary[p.id] ?? []} />
                    </span>
                  }
                  subtitle={
                    p.steam_id64 ? (
                      <PlayerIdLine
                        value={p.steam_id64}
                        title={p.eos_id ? `EOS ID: ${p.eos_id}` : undefined}
                      />
                    ) : undefined
                  }
                  meta={
                    <>
                      <span>{fmtDuration(p.total_time_played_seconds)}</span>
                      {online ? (
                        <span className="text-good">сейчас на сервере</span>
                      ) : (
                        <DateTime value={p.last_seen_at} />
                      )}
                    </>
                  }
                />
              );
            }}
          />
        )}
      </Card>

      {pageCount > 1 || (data !== null && data.total > PLAYERS_PAGE_SIZES[0]) ? (
        <div className="flex flex-wrap items-center justify-end gap-3">
          <span className="inline-flex items-center gap-2">
            <label htmlFor={pageSizeId} className="text-xs text-ink-3">
              На странице
            </label>
            <Select
              id={pageSizeId}
              size="sm"
              value={String(pageSize)}
              onChange={(event) => {
                setPageSize(Number(event.target.value));
                setPage(1);
              }}
            >
              {PLAYERS_PAGE_SIZES.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </Select>
          </span>
          {/* Пейджер виден и при одной странице (200 по умолчанию): видно, что список листается,
              а «На странице» рядом (ревью П6 W15). */}
          <Pagination
            page={page}
            pageCount={pageCount}
            onChange={setPage}
            allowJump
            labels={{
              previous: 'Назад',
              next: 'Вперёд',
              page: (current, of) => `Стр. ${current} из ${of}`,
            }}
          />
        </div>
      ) : null}
    </PageContainer>
  );
}
