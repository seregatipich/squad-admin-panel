'use client';

import Link from 'next/link';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BannedNameRuleModal } from '@/components/BannedNameRuleModal';
import { FilterDrawer, LoadMoreFooter } from '@/components/ListControls';
import { LoadFailureState } from '@/components/LoadFailureState';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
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
import { classifyLoadFailure } from '@/lib/data/access';
import { listChat } from '@/lib/data/chat';
import type { PlayerSummary, ServerRef } from '@/lib/data/dto';
import {
  type PlayerRefResolution,
  playerLabel,
  playerNames,
  resolvePlayerRef,
} from '@/lib/data/players';
import { listServerRefs } from '@/lib/data/servers';
import type { PlayerId } from '@/lib/ids';
import type { LiveEvent } from '@/lib/live-bus';
import { canBanNick, useMe } from '@/lib/me-context';
import { useCursorList } from '@/lib/use-cursor-list';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { usePolledResource } from '@/lib/use-polled-resource';
import { useUrlFilters } from '@/lib/use-url-filters';
import {
  buildQueryString,
  type ChatFilters,
  type ChatRow,
  chatListQuery,
  combineRows,
  dtoToRow,
  EMPTY_FILTERS,
  hasActiveFilters,
  hasDateFilter,
  liveMessageToRow,
  liveRowMatchesFilters,
  mergeHeadRows,
  parseFilters,
  playerHref,
  prependLiveRow,
  rowAuthor,
  scopeMeta,
  teamFlagMeta,
} from './helpers';
import { ScopeIcon } from './ScopeIcon';

const NO_SERVERS: readonly ServerRef[] = [];
const NO_NAMES: ReadonlyMap<PlayerId, string | null> = new Map();

const chatRowKey = (row: ChatRow) => row.key;

/** Delay between a live frame and the archive head refetch used while a player filter is active. */
const HEAD_REFETCH_DELAY_MS = 1000;

/** Состояние фильтра игрока: ник сводится к id до запроса чата (`GET /chat` ника не понимает). */
type PlayerFilterState =
  | PlayerRefResolution
  | { readonly kind: 'resolving' }
  | { readonly kind: 'failed'; readonly error: unknown };

function usePlayerFilter(query: string): PlayerFilterState {
  const [resolved, setResolved] = useState<{
    query: string;
    state: PlayerFilterState;
  } | null>(null);
  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    resolvePlayerRef(query, { signal: controller.signal }).then(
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

/** Ники авторов: у `ChatDto` есть только `player_id`, ник читается из профиля (кэш на странице). */
function useAuthorNames(rows: readonly ChatRow[]): ReadonlyMap<PlayerId, string | null> {
  const [names, setNames] = useState<ReadonlyMap<PlayerId, string | null>>(NO_NAMES);
  const missing = useMemo(() => {
    const ids = new Set<PlayerId>();
    for (const row of rows) {
      if (row.playerId !== null && !row.liveName && !names.has(row.playerId)) ids.add(row.playerId);
    }
    return [...ids].sort((a, b) => a - b);
  }, [rows, names]);
  const missingKey = missing.join(',');
  useEffect(() => {
    if (!missingKey) return;
    let alive = true;
    const ids = missingKey.split(',').map(Number);
    void playerNames(ids).then((found) => {
      if (!alive) return;
      setNames((prev) => {
        const next = new Map(prev);
        for (const id of ids) next.set(id, found.get(id) ?? null);
        return next;
      });
    });
    return () => {
      alive = false;
    };
  }, [missingKey]);
  return names;
}

export function ChatArchive() {
  const { filters, navigate } = useUrlFilters(parseFilters, buildQueryString);

  const [liveRows, setLiveRows] = useState<ChatRow[]>([]);
  const [liveEnabled, setLiveEnabled] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  // The filters a pending head refetch is valid for (null while the live feed is off); a mismatching refetch is discarded.
  const headRefetchFiltersRef = useRef<ChatFilters | null>(null);
  const headRefetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const serversResource = usePolledResource('chat:servers', () => listServerRefs());
  const servers = serversResource.data ?? NO_SERVERS;
  const serverNames = useMemo(() => new Map(servers.map((s) => [s.id, s.name])), [servers]);

  const canBan = canBanNick(useMe().me);

  const player = usePlayerFilter(filters.playerQuery);
  const playerRef = player.kind === 'ref' ? player.ref : undefined;
  // Пока ник не сведён к одному игроку, чат не запрашивается: иначе показались бы все сообщения.
  const listBlocked = player.kind !== 'none' && player.kind !== 'ref';

  const liveAvailable = !hasDateFilter(filters);
  const liveOn = liveEnabled && liveAvailable;

  const fetchPage = useCallback(
    async (cursor: string | null) => {
      if (listBlocked) return { items: [], nextCursor: null };
      const page = await listChat(chatListQuery(filters, playerRef, cursor));
      return { items: page.items.map(dtoToRow), nextCursor: page.next_cursor };
    },
    [filters, playerRef, listBlocked],
  );
  const list = useCursorList<ChatRow>({
    fetchPage,
    getId: chatRowKey,
    onRestart: () => {
      setLiveRows([]);
      setFailure(null);
    },
    onFirstPageError: (error) => {
      setFailure(error);
      return true;
    },
  });
  const { items: pageRows, setItems: setPageRows, loading } = list;

  useEffect(() => {
    headRefetchFiltersRef.current = liveOn ? filters : null;
    return () => {
      headRefetchFiltersRef.current = null;
      if (headRefetchTimerRef.current) clearTimeout(headRefetchTimerRef.current);
      headRefetchTimerRef.current = null;
    };
  }, [liveOn, filters]);

  // A live frame cannot be checked against the player filter (the archive resolves past
  // nicknames, SteamID64 and EOS ID); while it is active a frame only triggers a throttled
  // refetch of the archive head through the same endpoint, merged into the list.
  const scheduleHeadRefetch = useCallback(() => {
    if (headRefetchTimerRef.current) return;
    headRefetchTimerRef.current = setTimeout(async () => {
      headRefetchTimerRef.current = null;
      try {
        const page = await listChat(chatListQuery(filters, playerRef));
        if (headRefetchFiltersRef.current !== filters) return;
        setPageRows((prev) => mergeHeadRows(prev, page.items.map(dtoToRow)));
      } catch {
        // The next live frame schedules another refetch; a failed one needs no banner.
      }
    }, HEAD_REFETCH_DELAY_MS);
  }, [filters, playerRef, setPageRows]);

  const onChat = useCallback(
    (event: Extract<LiveEvent, { type: 'chat.message' }>) => {
      if (!liveOn || listBlocked) return;
      const row = liveMessageToRow(event.data);
      if (!liveRowMatchesFilters(row, filters)) return;
      if (filters.playerQuery) {
        scheduleHeadRefetch();
        return;
      }
      setLiveRows((prev) => prependLiveRow(prev, row));
    },
    [liveOn, listBlocked, filters, scheduleHeadRefetch],
  );
  useLiveSubscription('chat.message', onChat);

  useEffect(() => {
    if (!liveAvailable) setLiveRows([]);
  }, [liveAvailable]);

  const rows = useMemo(
    () => combineRows(liveOn ? liveRows : [], pageRows),
    [liveOn, liveRows, pageRows],
  );
  const names = useAuthorNames(rows);

  const filtersApplied = hasActiveFilters(filters);
  const resetFilters = useCallback(() => navigate(EMPTY_FILTERS), [navigate]);
  const loadFailure =
    player.kind === 'failed'
      ? classifyLoadFailure(player.error)
      : failure === null
        ? null
        : classifyLoadFailure(failure);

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
    hasDateFilter(filters),
    filters.flaggedOnly,
  ].filter(Boolean).length;
  const busy = loading || player.kind === 'resolving';

  return (
    <PageContainer>
      <PageHeader
        title="Чат"
        subtitle="Сообщения со всех серверов — по умолчанию за последние 24 часа. Флаги ставятся автоматически по правилам «Флаги чата»."
      />

      {/* Тулбар ленты (спека §1.9, макет chat-desktop.png): фильтры одной строкой вместо левой
          колонки. На телефоне — поиск, «Фильтры (n)» → Drawer и Live. */}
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
            placeholder="Текст сообщения (все слова)"
            clearLabel="Очистить поиск"
          />
        </div>
        <div className="min-w-0 flex-1 max-sm:hidden sm:order-3 sm:max-w-72">
          <SearchField
            value={filters.playerQuery}
            onCommit={(next) => navigate({ playerQuery: next.trim() })}
            label="Игрок (ник, SteamID64 или EOS ID)"
            placeholder="Ник, SteamID64 или EOS ID"
            clearLabel="Очистить поиск игрока"
          />
        </div>
        <Button className="order-2 sm:hidden" onClick={() => setDrawerOpen(true)}>
          {drawerFilterCount > 0 ? `Фильтры (${drawerFilterCount})` : 'Фильтры'}
        </Button>
        <div className="flex flex-wrap items-center gap-2 max-sm:hidden sm:order-4">
          <ServerPicker
            servers={servers}
            selected={filters.serverIds[0] ?? null}
            onChange={(id) => navigate({ serverIds: id ? [id] : [] })}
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

      {player.kind === 'ambiguous' ? (
        <AmbiguousPlayer
          input={player.input}
          candidates={player.candidates}
          onPick={(id) => navigate({ playerQuery: String(id) })}
        />
      ) : null}

      {loadFailure ? (
        <LoadFailureState failure={loadFailure} subject="чат" onRetry={list.loadFirstPage} />
      ) : player.kind === 'ambiguous' ? null : player.kind === 'unknown' ? (
        <EmptyState
          variant="filtered"
          title="Игрок не найден"
          description={`Ни один игрок не подходит под «${player.input}» — ни по нику (включая прошлые), ни по SteamID64 или EOS ID.`}
          action={<Button onClick={() => navigate({ playerQuery: '' })}>Убрать игрока</Button>}
        />
      ) : busy ? (
        <div className="rounded-card border border-line bg-surface p-3">
          <SkeletonTable rows={8} cols={4} label="Загружаем архив чата" />
        </div>
      ) : rows.length === 0 ? (
        <EmptyState
          variant={filtersApplied ? 'filtered' : 'initial'}
          title={filtersApplied ? 'Ничего не нашлось' : 'За последние 24 часа сообщений нет'}
          description={
            filtersApplied
              ? hasDateFilter(filters)
                ? 'Ни одно сообщение не подходит под запрос и выбранные фильтры.'
                : 'Ни одно сообщение за последние 24 часа не подходит под запрос. Более ранние — через «Период».'
              : 'Более ранние сообщения — через «Период». Новые появятся здесь, как только игроки напишут в чат.'
          }
          action={filtersApplied ? <Button onClick={resetFilters}>Сбросить фильтр</Button> : null}
        />
      ) : (
        <FeedCard
          label="Сообщения чата"
          footer={
            <>
              <LoadMoreFooter
                bordered
                hasMore={list.nextCursor !== null}
                loadingMore={list.loadingMore}
                onLoadMore={list.requestMore}
              />
              {list.nextCursor === null && !hasDateFilter(filters) ? (
                <p className="border-t border-line px-4 py-2 text-xs text-ink-3">
                  Это все сообщения за последние 24 часа. Более ранние — через «Период».
                </p>
              ) : null}
            </>
          }
        >
          {days.map((day) => (
            <FeedDay key={day.key} label={day.label}>
              {day.items.map((row) => (
                <ChatLine
                  key={row.key}
                  row={row}
                  author={rowAuthor(row, names)}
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

/** Ник подошёл нескольким игрокам: выбрать одного, чтобы не читать чужую переписку. */
function AmbiguousPlayer({
  input,
  candidates,
  onPick,
}: {
  input: string;
  candidates: readonly PlayerSummary[];
  onPick: (id: PlayerId) => void;
}) {
  return (
    <InlineBanner
      tone="info"
      title={`Под «${input}» подходят несколько игроков`}
      description="Выберите, чей чат показать. Если нужного нет — уточните ник или вставьте SteamID64."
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

const PICKER_TRIGGER =
  'inline-flex h-8 items-center gap-1.5 rounded-ctl border border-line bg-surface px-2.5 text-xs text-ink-2 transition-colors duration-150 hover:border-ink-3 hover:text-ink pointer-coarse:h-10';

const ALL_SERVERS = '';

/** Один сервер или все: `GET /chat` принимает не больше одного `server_id`. */
function ServerPicker({
  servers,
  selected,
  onChange,
}: {
  servers: readonly ServerRef[];
  selected: string | null;
  onChange: (id: string | null) => void;
}) {
  if (servers.length === 0) return null;
  const summary =
    selected === null
      ? 'все'
      : shortServerName(servers.find((server) => server.id === selected)?.name ?? '…');
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={PICKER_TRIGGER} aria-label={`Сервер: ${summary}`}>
        {`Сервер: ${summary}`}
        <ChevronDownIcon className="size-3.5 text-ink-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuRadioGroup
          value={selected ?? ALL_SERVERS}
          onValueChange={(value: string) => onChange(value === ALL_SERVERS ? null : value)}
        >
          <DropdownMenuRadioItem value={ALL_SERVERS}>Все серверы</DropdownMenuRadioItem>
          {servers.map((server) => (
            <DropdownMenuRadioItem key={server.id} value={server.id}>
              {server.name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const PERIOD_HINT =
  'Без дат — последние 24 часа; только «По дату» — сутки до неё. Не больше 366 дней. Пока задан период, живой поток выключен.';

function periodSummary(from: string, to: string): string {
  if (!from && !to) return 'последние 24 ч';
  if (!from) return `сутки до ${isoToRuDate(to)}`;
  return `${isoToRuDate(from)} – ${to ? isoToRuDate(to) : 'сейчас'}`;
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
  return (
    <Popover>
      <PopoverTrigger className={PICKER_TRIGGER}>
        <CalendarIcon className="size-3.5 text-ink-4" />
        {`Период: ${periodSummary(from, to)}`}
        <ChevronDownIcon className="size-3.5 text-ink-4" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64">
        <PeriodFields from={from} to={to} onChange={onChange} />
        <p className="text-2xs text-ink-3">{PERIOD_HINT}</p>
      </PopoverContent>
    </Popover>
  );
}

function PeriodFields({
  from,
  to,
  onChange,
}: {
  from: string;
  to: string;
  onChange: (partial: Partial<ChatFilters>) => void;
}) {
  return (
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
  );
}

/**
 * Строка ленты чата (спека §1.9): время · сервер · канал · `Ник: текст`. Сообщение с флагом —
 * warn-линия слева и бейдж, админ-канал — accent-линия. Действия — в «⋯», кнопок в строке нет.
 * На телефоне мета-ряд над текстом.
 */
function ChatLine({
  row,
  author,
  serverName,
  canBan,
}: {
  row: ChatRow;
  author: string;
  serverName: string | null;
  canBan: boolean;
}) {
  const [banOpen, setBanOpen] = useState(false);
  const scope = scopeMeta(row.scope);
  const team = teamFlagMeta(row.teamId);
  const href = playerHref(row);
  // Забанить можно только известный ник: `#id` и «Сервер» — не ники.
  const nickKnown =
    row.liveName !== null || (row.playerId !== null && author !== `#${row.playerId}`);
  const tone = row.isFlagged
    ? 'shadow-[inset_2px_0_0_var(--color-warn)] bg-warn/5'
    : row.scope === 'admin'
      ? 'shadow-[inset_2px_0_0_var(--color-accent)] bg-accent/5'
      : '';
  const actions: RowAction[] = [
    ...(href ? [{ label: 'Профиль игрока', href }] : []),
    ...(canBan && nickKnown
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
            {author}
          </Link>
        ) : (
          <span className="font-medium text-ink-2">{author}</span>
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
            label={`Действия: ${author}`}
            title={author}
            cancelLabel="Отмена"
            actions={actions}
          />
        </span>
      ) : null}
      {canBan && nickKnown ? (
        <BannedNameRuleModal
          open={banOpen}
          initial={{ pattern: author, match_type: 'exact' }}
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
  servers: readonly ServerRef[];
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
          label="Игрок (ник, SteamID64 или EOS ID)"
          placeholder="Ник, SteamID64 или EOS ID"
          clearLabel="Очистить поиск игрока"
        />
      </div>

      {servers.length > 0 ? (
        <fieldset className="space-y-1.5">
          <legend className="block text-xs font-medium text-ink-2">Сервер</legend>
          <div className="space-y-1">
            <Checkbox
              label="Все серверы"
              checked={filters.serverIds.length === 0}
              onChange={() => onChange({ serverIds: [] })}
            />
            {servers.map((server) => (
              <Checkbox
                key={server.id}
                label={<span className="truncate">{server.name}</span>}
                checked={filters.serverIds[0] === server.id}
                onChange={() => onChange({ serverIds: [server.id] })}
              />
            ))}
          </div>
        </fieldset>
      ) : null}

      <div className="space-y-1.5">
        <PeriodFields from={filters.from} to={filters.to} onChange={onChange} />
        <p className="text-2xs text-ink-3">{PERIOD_HINT}</p>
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
