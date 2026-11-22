'use client';

import type { ServerListResponse, ServerOption } from '@squad/shared-types';
import Link from 'next/link';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BannedNameRuleModal } from '@/components/BannedNameRuleModal';
import { FilterDrawer, LoadMoreFooter } from '@/components/ListControls';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/shadcn/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/shadcn/popover';
import { FeedCard, FeedDay, groupByDay, type RowAction, RowActions } from '@/components/templates';
import {
  Badge,
  Button,
  CalendarIcon,
  Card,
  Checkbox,
  ChevronDownIcon,
  DateField,
  DateTime,
  EmptyState,
  InlineBanner,
  isoToRuDate,
  PageContainer,
  PageHeader,
  SearchField,
  SkeletonTable,
} from '@/components/ui';
import { apiFetch } from '@/lib/api';
import { toggleValue } from '@/lib/list-filters';
import type { LiveEvent } from '@/lib/live-bus';
import { canBanNick, useMe } from '@/lib/me-context';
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

/**
 * Тон пилюли канала: `helpers.ts` хранит готовые классы, но это общий модуль, поэтому здесь
 * канал переводится в тон дизайн-системы; смысл несёт подпись.
 */
const NO_SERVERS: ServerOption[] = [];

const chatRowKey = (row: ChatRow) => row.key;

/** Delay between a live frame and the archive head refetch used while a player filter is active. */
const HEAD_REFETCH_DELAY_MS = 1000;

export function ChatArchive() {
  const { filters, navigate } = useUrlFilters(parseFilters, buildQueryString);

  const [liveRows, setLiveRows] = useState<ChatRow[]>([]);
  const [liveEnabled, setLiveEnabled] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  // The filters a pending head refetch is valid for (null while the live feed is off); a mismatching refetch is discarded.
  const headRefetchFiltersRef = useRef<ChatFilters | null>(null);
  const headRefetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const serversResource = useApiResource<ServerListResponse>('/api/v1/servers');
  const servers = serversResource.data?.items ?? NO_SERVERS;

  const canBan = canBanNick(useMe().me);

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

  const singleServer = filters.serverIds.length === 1 || servers.length === 1;
  const days = useMemo(() => groupByDay(rows, (row) => row.sentAt), [rows]);
  const drawerFilterCount = [
    Boolean(filters.playerQuery),
    filters.serverIds.length > 0,
    filters.scopes.length > 0,
    Boolean(filters.from || filters.to),
    filters.flaggedOnly,
  ].filter(Boolean).length;

  return (
    <PageContainer>
      <PageHeader
        title="Чат"
        subtitle="Все сообщения со всех серверов. Флаги ставятся автоматически по правилам «Флаги чата»."
      />

      {/* Тулбар ленты (спека §1.9, макет chat-desktop.png): фильтры одной строкой вместо левой
          колонки. На телефоне — поиск, «Фильтры (n)» → Drawer и строка Live + каналы. */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="order-3 sm:order-1">
          <LiveToggle
            on={liveOn}
            available={liveAvailable}
            onToggle={() => setLiveEnabled((value) => !value)}
          />
        </span>
        <div className="order-1 min-w-40 flex-1 sm:order-2 sm:max-w-72">
          <SearchField
            value={filters.text}
            onCommit={(next) => navigate({ text: next.trim() })}
            label="Поиск по тексту сообщений"
            placeholder="Текст сообщения"
            clearLabel="Очистить поиск"
          />
        </div>
        <div className="min-w-0 flex-1 max-sm:hidden sm:order-3 sm:max-w-72">
          <SearchField
            value={filters.playerQuery}
            onCommit={(next) => navigate({ playerQuery: next.trim() })}
            label="Поиск игрока (ник, SteamID64 или EOS ID)"
            placeholder="Ник, SteamID64 или EOS ID"
            clearLabel="Очистить поиск игрока"
          />
        </div>
        <Button className="order-2 sm:hidden" onClick={() => setDrawerOpen(true)}>
          {drawerFilterCount > 0 ? `Фильтры (${drawerFilterCount})` : 'Фильтры'}
        </Button>
        {/* Phone: «Живой поток» and the channels start a second row under the search. */}
        <span aria-hidden="true" className="order-2 h-0 basis-full sm:hidden" />
        {/* Desktop: channels and the pickers start a second toolbar row. */}
        <span aria-hidden="true" className="hidden h-0 basis-full sm:order-4 sm:block" />
        <div className="order-4 min-w-0 max-sm:flex-1 max-sm:overflow-hidden sm:order-5">
          <ChannelToggles selected={filters.scopes} onChange={(scopes) => navigate({ scopes })} />
        </div>
        <div className="flex flex-wrap items-center gap-2 max-sm:hidden sm:order-6">
          <ServerPicker
            servers={servers}
            selected={filters.serverIds}
            onChange={(serverIds) => navigate({ serverIds })}
          />
          <PeriodPicker from={filters.from} to={filters.to} onChange={navigate} />
          <TogglePill
            label="Помеченные"
            checked={filters.flaggedOnly}
            onChange={(flaggedOnly) => navigate({ flaggedOnly })}
          />
        </div>
        <div className="order-7 ml-auto flex items-center gap-2">
          {filtersApplied ? (
            <Button size="sm" variant="plain" onClick={resetFilters}>
              Сбросить фильтр
            </Button>
          ) : null}
          {rows.length > 0 ? (
            <span className="text-xs text-ink-3 max-sm:hidden">{`Показано ${rows.length}`}</span>
          ) : null}
        </div>
      </div>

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
      {error && !loading && rows.length === 0 ? null : loading ? (
        <div className="rounded-card border border-line bg-surface p-3">
          <SkeletonTable rows={8} cols={4} label="Загружаем архив чата" />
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
          action={filtersApplied ? <Button onClick={resetFilters}>Сбросить фильтр</Button> : null}
        />
      ) : (
        <FeedCard
          label="Сообщения чата"
          footer={
            <LoadMoreFooter
              bordered
              hasMore={list.nextCursor !== null}
              loadingMore={list.loadingMore}
              onLoadMore={list.requestMore}
            />
          }
        >
          {days.map((day) => (
            <FeedDay key={day.key} label={day.label}>
              {day.items.map((row) => (
                <ChatLine
                  key={row.key}
                  row={row}
                  serverName={singleServer ? null : (serverNames.get(row.serverId) ?? null)}
                  canBan={canBan}
                />
              ))}
            </FeedDay>
          ))}
        </FeedCard>
      )}

      <FilterDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)}>
        {drawerOpen ? filterPanel : null}
      </FilterDrawer>
    </PageContainer>
  );
}

/** Короткое имя сервера для колонки ленты: «Северная бригада | Narva» → «Narva». */
function shortServerName(name: string): string {
  const tail = name.split('|').at(-1)?.trim();
  return tail || name;
}

/**
 * Pill-переключатель на настоящем чекбоксе: доступное имя и состояние читаются как у
 * `Checkbox`, а выглядит как кнопка тулбара; включённое состояние — accent-dim (спека §1.9).
 */
function TogglePill({
  label,
  checked,
  onChange,
  disabled = false,
  title,
  icon,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  title?: string;
  icon?: ReactNode;
}) {
  return (
    <label
      title={title}
      className={`relative inline-flex h-8 shrink-0 cursor-pointer select-none items-center gap-1.5 whitespace-nowrap rounded-ctl border px-2.5 text-xs transition-colors duration-150 has-focus-visible:outline-2 has-focus-visible:outline-accent pointer-coarse:h-10 ${
        checked
          ? 'border-accent/40 bg-accent/10 text-ink'
          : 'border-line bg-surface text-ink-2 hover:border-ink-3 hover:text-ink'
      } ${disabled ? 'cursor-not-allowed opacity-50' : ''}`}
    >
      <input
        type="checkbox"
        className="sr-only"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      {icon}
      {label}
    </label>
  );
}

function LiveToggle({
  on,
  available,
  onToggle,
}: {
  on: boolean;
  available: boolean;
  onToggle: () => void;
}) {
  return (
    <TogglePill
      label="Живой поток"
      checked={on}
      disabled={!available}
      onChange={onToggle}
      title={
        available
          ? undefined
          : 'Живой поток недоступен при фильтре по дате — очистите даты, чтобы получать новые сообщения.'
      }
      icon={
        <span
          aria-hidden="true"
          className={`size-1.5 rounded-full ${on ? 'bg-accent' : 'bg-ink-4'}`}
        />
      }
    />
  );
}

/** Каналы `ToggleGroup`-ом: «Все каналы» — пустой выбор, остальные включаются по одному. */
function ChannelToggles({
  selected,
  onChange,
}: {
  selected: ChatScope[];
  onChange: (scopes: ChatScope[]) => void;
}) {
  return (
    // `relative` обязателен: скрытые `sr-only` чекбоксы пилюль позиционируются абсолютно, и без
    // него их ближайший позиционированный предок — вне ряда, поэтому прокрученные за край каналы
    // раздували страницу на телефоне до 668px (ревью пакета 3, B1). Ряд длиннее экрана
    // прокручивается внутри себя и затухает у правого края (§1.7); паддинг справа даёт докрутить
    // последний канал из-под затухания.
    <fieldset className="relative flex min-w-0 max-w-full items-center gap-1 overflow-x-auto max-sm:pr-8 max-sm:[mask-image:linear-gradient(to_right,#000_calc(100%-2rem),transparent)] max-sm:[-webkit-mask-image:linear-gradient(to_right,#000_calc(100%-2rem),transparent)]">
      <legend className="sr-only">Каналы</legend>
      <TogglePill
        label="Все каналы"
        checked={selected.length === 0}
        onChange={() => onChange([])}
      />
      {CHAT_SCOPES.map((scope) => (
        <TogglePill
          key={scope}
          label={SCOPE_META[scope].labelRu}
          icon={<ScopeIcon icon={SCOPE_META[scope].icon} className="size-3.5" />}
          checked={selected.includes(scope)}
          onChange={() => onChange(toggleValue(selected, scope))}
        />
      ))}
    </fieldset>
  );
}

const PICKER_TRIGGER =
  'inline-flex h-8 items-center gap-1.5 rounded-ctl border border-line bg-surface px-2.5 text-xs text-ink-2 transition-colors duration-150 hover:border-ink-3 hover:text-ink pointer-coarse:h-10';

function ServerPicker({
  servers,
  selected,
  onChange,
}: {
  servers: ServerOption[];
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  if (servers.length === 0) return null;
  const summary =
    selected.length === 0
      ? 'все'
      : selected.length === 1
        ? shortServerName(servers.find((server) => server.id === selected[0])?.display_name ?? '…')
        : String(selected.length);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={PICKER_TRIGGER} aria-label={`Сервер: ${summary}`}>
        {`Сервер: ${summary}`}
        <ChevronDownIcon className="size-3.5 text-ink-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuCheckboxItem
          checked={selected.length === 0}
          onCheckedChange={() => onChange([])}
        >
          Все серверы
        </DropdownMenuCheckboxItem>
        {servers.map((server) => (
          <DropdownMenuCheckboxItem
            key={server.id}
            checked={selected.includes(server.id)}
            onCheckedChange={() => onChange(toggleValue(selected, server.id))}
          >
            {server.display_name}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** «Период ▾»: два поля дд.мм.гггг в поповере (BUG-12 — без маски браузера `mm/dd/yyyy`). */
function PeriodPicker({
  from,
  to,
  onChange,
}: {
  from: string;
  to: string;
  onChange: (partial: Partial<ChatFilters>) => void;
}) {
  const summary =
    from || to ? `${from ? isoToRuDate(from) : '…'} – ${to ? isoToRuDate(to) : '…'}` : 'всё время';
  return (
    <Popover>
      <PopoverTrigger className={PICKER_TRIGGER}>
        <CalendarIcon className="size-3.5 text-ink-4" />
        {`Период: ${summary}`}
        <ChevronDownIcon className="size-3.5 text-ink-4" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64">
        <div className="grid grid-cols-2 gap-2">
          <div className="flex flex-col gap-1 text-xs text-ink-2">
            <span aria-hidden="true">С даты</span>
            <DateField
              aria-label="С даты"
              value={from}
              onChange={(next) => onChange({ from: next })}
              size="sm"
            />
          </div>
          <div className="flex flex-col gap-1 text-xs text-ink-2">
            <span aria-hidden="true">По дату</span>
            <DateField
              aria-label="По дату"
              value={to}
              onChange={(next) => onChange({ to: next })}
              size="sm"
            />
          </div>
        </div>
        <p className="text-2xs text-ink-3">Пока задан период, живой поток выключен.</p>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Строка ленты чата (спека §1.9): время · сервер · канал · `Ник: текст`. Сообщение с флагом —
 * warn-линия слева и бейдж, админ-канал и бродкаст — accent-линия. Действия — в «⋯», кнопок в
 * строке нет. На телефоне мета-ряд над текстом.
 */
function ChatLine({
  row,
  serverName,
  canBan,
}: {
  row: ChatRow;
  serverName: string | null;
  canBan: boolean;
}) {
  const [banOpen, setBanOpen] = useState(false);
  const scope = scopeMeta(row.scope);
  const team = teamFlagMeta(row.teamId);
  const href = playerHref(row);
  const tone = row.isFlagged
    ? 'shadow-[inset_2px_0_0_var(--color-warn)] bg-warn/5'
    : row.scope === 'admin' || row.scope === 'broadcast'
      ? 'shadow-[inset_2px_0_0_var(--color-accent)] bg-accent/5'
      : '';
  const actions: RowAction[] = [
    ...(href ? [{ label: 'Профиль игрока', href }] : []),
    ...(canBan
      ? [{ label: 'Забанить ник…', destructive: true, onSelect: () => setBanOpen(true) }]
      : []),
  ];
  return (
    <li
      className={`group/line relative flex items-start gap-x-3 px-3 py-1.5 text-[13px] leading-5 max-sm:flex-col sm:px-4 ${tone}`}
    >
      <div className="flex shrink-0 items-center gap-2 max-sm:w-full max-sm:pr-10 sm:pt-px">
        <DateTime
          value={row.sentAt}
          mode="clock"
          className="w-[62px] font-mono text-2xs text-ink-3 tabular-nums max-sm:w-auto"
        />
        {serverName ? (
          <span
            title={serverName}
            className="w-16 truncate font-mono text-2xs text-ink-4 max-sm:w-auto"
          >
            {shortServerName(serverName)}
          </span>
        ) : null}
        <span className="sm:w-24">
          <Badge size="sm">
            <ScopeIcon icon={scope.icon} className="size-3" />
            {scope.labelRu}
          </Badge>
        </span>
        <span title={team ? 'Команда' : undefined} className="font-mono text-2xs text-ink-4 sm:w-5">
          {team?.label}
        </span>
      </div>
      <p className="min-w-0 flex-1 wrap-anywhere">
        {href ? (
          <Link
            href={href}
            className="touch-hit font-medium text-accent no-underline hover:brightness-110"
          >
            {row.nickname}
          </Link>
        ) : (
          <span className="font-medium text-ink-2">{row.nickname}</span>
        )}
        <span className="text-ink-3">: </span>
        <span className="text-ink">{row.message}</span>
        {row.isFlagged ? (
          <span className="ml-1.5">
            <Badge size="sm" tone="warn" title="Помечено фильтром чата">
              флаг
            </Badge>
          </span>
        ) : null}
      </p>
      {actions.length > 0 ? (
        <span className="shrink-0 opacity-0 transition-opacity group-hover/line:opacity-100 group-focus-within/line:opacity-100 pointer-coarse:opacity-100 max-sm:absolute max-sm:top-0.5 max-sm:right-1">
          <RowActions
            label={`Действия: ${row.nickname}`}
            title={row.nickname}
            cancelLabel="Отмена"
            actions={actions}
          />
        </span>
      ) : null}
      {canBan ? (
        <BannedNameRuleModal
          open={banOpen}
          initial={{ pattern: row.nickname, match_type: 'exact' }}
          onClose={() => setBanOpen(false)}
          onSaved={() => setBanOpen(false)}
        />
      ) : null}
    </li>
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
        <div className="flex flex-col gap-1 text-xs text-ink-2">
          <span aria-hidden="true">С даты</span>
          <DateField
            aria-label="С даты"
            value={filters.from}
            onChange={(from) => onChange({ from })}
            size="sm"
          />
        </div>
        <div className="flex flex-col gap-1 text-xs text-ink-2">
          <span aria-hidden="true">По дату</span>
          <DateField
            aria-label="По дату"
            value={filters.to}
            onChange={(to) => onChange({ to })}
            size="sm"
          />
        </div>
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
