'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BanNickButton } from '@/components/BannedNameRuleModal';
import { FilterDrawer, LoadMoreFooter } from '@/components/ListControls';
import {
  Badge,
  type BadgeTone,
  Button,
  Card,
  Checkbox,
  EmptyState,
  InlineBanner,
  PageContainer,
  PageHeader,
  SearchField,
  SkeletonTable,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
  Toolbar,
  type ToolbarProps,
} from '@/components/ui';
import { apiFetch } from '@/lib/api';
import { toggleValue } from '@/lib/list-filters';
import type { LiveEvent } from '@/lib/live-bus';
import { hasPermission, useMe } from '@/lib/me-context';
import { useCursorList } from '@/lib/use-cursor-list';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { useApiResource } from '@/lib/use-polled-resource';
import { useUrlFilters } from '@/lib/use-url-filters';
import {
  apiItemToRow,
  buildApiQuery,
  buildQueryString,
  CHAT_SCOPES,
  type ChatApiItem,
  type ChatFilters,
  type ChatRow,
  type ChatScope,
  combineRows,
  EMPTY_FILTERS,
  formatArchiveTime,
  hasActiveFilters,
  hasDateFilter,
  liveMessageToRow,
  liveRowMatchesFilters,
  mergeHeadRows,
  parseFilters,
  playerHref,
  prependLiveRow,
  SCOPE_META,
  scopeMeta,
  teamFlagMeta,
} from './helpers';
import { ScopeIcon } from './ScopeIcon';

interface ChatListResponse {
  items: ChatApiItem[];
  next_cursor: string | null;
}

interface ServerOption {
  id: string;
  display_name: string;
}

/**
 * Тон пилюли канала: `helpers.ts` хранит готовые классы, но это общий модуль, поэтому здесь
 * канал переводится в тон дизайн-системы; смысл несёт подпись.
 */
const NO_SERVERS: ServerOption[] = [];

const chatRowKey = (row: ChatRow) => row.key;

/** Delay between a live frame and the archive head refetch used while a player filter is active. */
const HEAD_REFETCH_DELAY_MS = 1000;

const SCOPE_TONE: Record<ChatScope, BadgeTone> = {
  all: 'accent',
  team: 'good',
  squad: 'warn',
  admin: 'crit',
  broadcast: 'accent',
  direct: 'neutral',
};

/** Пилюля команды: два соседних значения должны различаться, не более того. */
const TEAM_TONE: Record<number, BadgeTone> = { 1: 'accent', 2: 'warn' };

export function ChatArchive() {
  const { filters, navigate } = useUrlFilters(parseFilters, buildQueryString);

  const [liveRows, setLiveRows] = useState<ChatRow[]>([]);
  const [liveEnabled, setLiveEnabled] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  // The filters a pending head refetch is valid for (null while the live feed is off); a mismatching refetch is discarded.
  const headRefetchFiltersRef = useRef<ChatFilters | null>(null);
  const headRefetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const serversResource = useApiResource<{ items?: ServerOption[] }>('/api/v1/servers');
  const servers = serversResource.data?.items ?? NO_SERVERS;

  // Visibility of «Забанить ник» derives from the squad `ban` permission and `mod:ban_perm` (a nick rule never expires) on /api/v1/me, as in servers/[id]/page.tsx.
  const { me } = useMe();
  const canBan =
    (me?.squad_permissions?.includes('ban') ?? false) && hasPermission(me, 'mod:ban_perm');

  const serverNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const server of servers) map.set(server.id, server.display_name);
    return map;
  }, [servers]);

  const liveAvailable = !hasDateFilter(filters);
  const liveOn = liveEnabled && liveAvailable;

  const fetchPage = useCallback(
    (cursor: string | null) =>
      apiFetch<ChatListResponse>(`/api/v1/chat/messages?${buildApiQuery(filters, cursor)}`).then(
        (data) => ({ items: data.items.map(apiItemToRow), nextCursor: data.next_cursor }),
      ),
    [filters],
  );
  const list = useCursorList({
    fetchPage,
    getId: chatRowKey,
    onRestart: () => setLiveRows([]),
  });
  const { items: pageRows, setItems: setPageRows, loading, error } = list;

  useEffect(() => {
    headRefetchFiltersRef.current = liveOn ? filters : null;
    return () => {
      headRefetchFiltersRef.current = null;
      if (headRefetchTimerRef.current) clearTimeout(headRefetchTimerRef.current);
      headRefetchTimerRef.current = null;
    };
  }, [liveOn, filters]);

  // The archive matches the player filter against past nicknames, SteamID64 and EOS ID, which a
  // live frame cannot be checked against; while it is active a frame only triggers a throttled
  // refetch of the archive head through the same endpoint, merged into the list.
  const scheduleHeadRefetch = useCallback(() => {
    if (headRefetchTimerRef.current) return;
    headRefetchTimerRef.current = setTimeout(async () => {
      headRefetchTimerRef.current = null;
      try {
        const data = await apiFetch<ChatListResponse>(
          `/api/v1/chat/messages?${buildApiQuery(filters)}`,
        );
        if (headRefetchFiltersRef.current !== filters) return;
        setPageRows((prev) => mergeHeadRows(prev, data.items.map(apiItemToRow)));
      } catch {
        // The next live frame schedules another refetch; a failed one needs no banner.
      }
    }, HEAD_REFETCH_DELAY_MS);
  }, [filters, setPageRows]);

  const onChat = useCallback(
    (event: Extract<LiveEvent, { type: 'chat.message' }>) => {
      if (!liveOn) return;
      const row = liveMessageToRow(event.data);
      if (!liveRowMatchesFilters(row, filters)) return;
      if (filters.playerQuery) {
        scheduleHeadRefetch();
        return;
      }
      setLiveRows((prev) => prependLiveRow(prev, row));
    },
    [liveOn, filters, scheduleHeadRefetch],
  );
  useLiveSubscription('chat.message', onChat);

  useEffect(() => {
    if (!liveAvailable) setLiveRows([]);
  }, [liveAvailable]);

  const rows = useMemo(
    () => combineRows(liveOn ? liveRows : [], pageRows),
    [liveOn, liveRows, pageRows],
  );

  const filtersApplied = hasActiveFilters(filters);
  const resetFilters = useCallback(() => navigate(EMPTY_FILTERS), [navigate]);
  const resetProps: ToolbarProps = filtersApplied
    ? { onReset: resetFilters, resetLabel: 'Сбросить фильтр' }
    : {};

  const filterPanel = (
    <FilterSidebar
      filters={filters}
      servers={servers}
      liveAvailable={liveAvailable}
      liveEnabled={liveEnabled}
      onToggleLive={() => setLiveEnabled((value) => !value)}
      onChange={navigate}
    />
  );

  return (
    <PageContainer>
      <PageHeader
        title="Чат"
        subtitle="Глобальный архив внутриигрового чата всех серверов: поиск по игроку и тексту, фильтры по серверам, каналам и дате. Бродкасты админов идут вперемешку с сообщениями игроков."
      />

      <Toolbar
        search={
          <SearchField
            value={filters.text}
            onCommit={(next) => navigate({ text: next.trim() })}
            label="Поиск по тексту сообщений"
            placeholder="Текст сообщения"
            clearLabel="Очистить поиск"
          />
        }
        filters={
          <Button className="xl:hidden" onClick={() => setDrawerOpen(true)}>
            Фильтры
          </Button>
        }
        {...resetProps}
        summary={rows.length > 0 ? `Показано ${rows.length}` : undefined}
      />

      <div className="flex gap-6">
        {/* The filter column shows from 1280 px: below that the seven-column table and the
            288 px column do not fit side by side, and the filters live in the drawer. */}
        <aside className="hidden w-72 shrink-0 xl:block">{filterPanel}</aside>

        <section className="min-w-0 flex-1 space-y-4">
          {error ? (
            <InlineBanner
              tone="crit"
              title="Не удалось загрузить чат"
              description={error}
              action={
                <Button size="sm" onClick={list.loadFirstPage}>
                  Повторить
                </Button>
              }
            />
          ) : null}

          {/* A failed load leaves no rows: the banner above says so, an empty-state card would claim there are none. */}
          {error && !loading && rows.length === 0 ? null : (
            <Card padding="none">
              {loading ? (
                <div className="p-3">
                  <SkeletonTable rows={8} cols={6} label="Загружаем архив чата" />
                </div>
              ) : rows.length === 0 ? (
                <EmptyState
                  variant={filtersApplied ? 'filtered' : 'initial'}
                  title={filtersApplied ? 'Ничего не нашлось' : 'Сообщений пока нет'}
                  description={
                    filtersApplied
                      ? 'Ни одно сообщение не подходит под запрос и выбранные фильтры.'
                      : 'Как только игроки напишут в чат, сообщения появятся здесь.'
                  }
                  action={
                    filtersApplied ? <Button onClick={resetFilters}>Сбросить фильтр</Button> : null
                  }
                />
              ) : (
                <>
                  {/* Narrower than the table's minimum (tablets, small laptops) it scrolls
                      sideways inside the card instead of widening the page. */}
                  <div className="max-xl:overflow-x-auto">
                    <Table ariaLabel="Сообщения чата">
                      <TableHead>
                        <TableRow>
                          <Th>Время</Th>
                          <Th>Сервер</Th>
                          <Th>Команда</Th>
                          <Th>Игрок</Th>
                          <Th>Канал</Th>
                          <Th>Сообщение</Th>
                          {canBan ? <Th align="right">Действия</Th> : null}
                        </TableRow>
                      </TableHead>
                      <TableBody>
                        {rows.map((row) => (
                          <ChatTableRow
                            key={row.key}
                            row={row}
                            serverName={serverNames.get(row.serverId)}
                            canBan={canBan}
                          />
                        ))}
                      </TableBody>
                    </Table>
                  </div>

                  <LoadMoreFooter
                    bordered
                    hasMore={list.nextCursor !== null}
                    loadingMore={list.loadingMore}
                    onLoadMore={list.requestMore}
                  />
                </>
              )}
            </Card>
          )}
        </section>
      </div>

      <FilterDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)}>
        {filterPanel}
      </FilterDrawer>
    </PageContainer>
  );
}

function ChatTableRow({
  row,
  serverName,
  canBan,
}: {
  row: ChatRow;
  serverName: string | undefined;
  canBan: boolean;
}) {
  const scope = scopeMeta(row.scope);
  const team = teamFlagMeta(row.teamId);
  const href = playerHref(row);
  return (
    <TableRow interactive className="align-top">
      <Td className="whitespace-nowrap font-mono text-2xs text-ink-3">
        {formatArchiveTime(row.sentAt)}
      </Td>
      {/* Server names and nicknames wrap: kept on one line, a long server name and a long
          nickname together pushed the table past the window and the page scrolled sideways. */}
      <Td className="min-w-28 text-xs text-ink-2">
        {serverName ?? `${row.serverId.slice(0, 8)}…`}
      </Td>
      <Td>
        {team ? (
          <Badge size="sm" tone={TEAM_TONE[row.teamId ?? 0] ?? 'neutral'}>
            {team.label}
          </Badge>
        ) : (
          <span className="text-ink-4">—</span>
        )}
      </Td>
      <Td className="min-w-24 wrap-anywhere">
        {href ? (
          <Link href={href} className="font-medium text-accent no-underline hover:brightness-110">
            {row.nickname}
          </Link>
        ) : (
          <span className="font-medium text-ink-2">{row.nickname}</span>
        )}
      </Td>
      <Td>
        <Badge size="sm" tone={SCOPE_TONE[row.scope]}>
          <ScopeIcon icon={scope.icon} className="size-3" />
          {scope.labelRu}
        </Badge>
      </Td>
      {/* `wrap-anywhere`, not `break-words`: only it lowers the cell's minimum width, so one
          long word or link wraps instead of stretching the table past the window. */}
      <Td className="min-w-40 wrap-anywhere text-ink">
        {row.isFlagged ? (
          <Badge size="sm" tone="crit" title="Помечено фильтром чата">
            флаг
          </Badge>
        ) : null}{' '}
        {row.message}
      </Td>
      {canBan ? (
        <Td align="right" className="whitespace-nowrap">
          <BanNickButton nick={row.nickname} canBan={canBan} />
        </Td>
      ) : null}
    </TableRow>
  );
}

function FilterSidebar({
  filters,
  servers,
  liveAvailable,
  liveEnabled,
  onToggleLive,
  onChange,
}: {
  filters: ChatFilters;
  servers: ServerOption[];
  liveAvailable: boolean;
  liveEnabled: boolean;
  onToggleLive: () => void;
  onChange: (partial: Partial<ChatFilters>) => void;
}) {
  return (
    <Card className="space-y-4">
      <div className="space-y-1.5">
        <span className="block text-xs font-medium text-ink-2">Игрок</span>
        <SearchField
          value={filters.playerQuery}
          onCommit={(next) => onChange({ playerQuery: next.trim() })}
          label="Поиск игрока (ник, SteamID64 или EOS ID)"
          placeholder="Ник, SteamID64 или EOS ID"
          clearLabel="Очистить поиск игрока"
        />
      </div>

      <div className="space-y-1.5">
        <span className="block text-xs font-medium text-ink-2">Каналы</span>
        <div className="space-y-1">
          {CHAT_SCOPES.map((scope) => (
            <Checkbox
              key={scope}
              label={
                <span className="inline-flex items-center gap-1">
                  <ScopeIcon icon={SCOPE_META[scope].icon} className="size-3.5" />
                  {SCOPE_META[scope].labelRu}
                </span>
              }
              checked={filters.scopes.includes(scope)}
              onChange={() => onChange({ scopes: toggleValue(filters.scopes, scope) })}
            />
          ))}
        </div>
      </div>

      {servers.length > 0 ? (
        <div className="space-y-1.5">
          <span className="block text-xs font-medium text-ink-2">Серверы</span>
          <div className="space-y-1">
            {servers.map((server) => (
              <Checkbox
                key={server.id}
                label={<span className="truncate">{server.display_name}</span>}
                checked={filters.serverIds.includes(server.id)}
                onChange={() => onChange({ serverIds: toggleValue(filters.serverIds, server.id) })}
              />
            ))}
          </div>
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1 text-xs text-ink-2">
          С даты
          <input
            type="date"
            value={filters.from}
            onChange={(event) => onChange({ from: event.target.value })}
            className="h-8 w-full rounded-ctl border border-line bg-raised px-2 text-xs text-ink"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-ink-2">
          По дату
          <input
            type="date"
            value={filters.to}
            onChange={(event) => onChange({ to: event.target.value })}
            className="h-8 w-full rounded-ctl border border-line bg-raised px-2 text-xs text-ink"
          />
        </label>
      </div>

      <div className="space-y-2 border-t border-line pt-3">
        <Checkbox
          label="Только помеченные фильтром"
          checked={filters.flaggedOnly}
          onChange={(event) => onChange({ flaggedOnly: event.target.checked })}
        />
        <Checkbox
          label="Живой поток"
          checked={liveEnabled && liveAvailable}
          disabled={!liveAvailable}
          onChange={onToggleLive}
        />
        {!liveAvailable ? (
          <p className="text-xs text-ink-3">
            Живой поток недоступен при фильтре по дате — очистите даты, чтобы получать новые
            сообщения.
          </p>
        ) : null}
      </div>
    </Card>
  );
}
