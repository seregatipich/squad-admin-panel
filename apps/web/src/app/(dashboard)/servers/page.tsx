'use client';
import Link from 'next/link';
import { useCallback, useMemo, useState } from 'react';
import { FactionFlag } from '@/components/FactionFlag';
import { layerGamemode, MapArt, mapBaseName } from '@/components/MapArt';
import {
  Badge,
  Button,
  ButtonLink,
  Card,
  EmptyState,
  formatClock,
  InlineBanner,
  PageContainer,
  PageHeader,
  PlusIcon,
  SearchField,
  Select,
  Skeleton,
  StatusDot,
  type StatusState,
  Toolbar,
  UsersIcon,
} from '@/components/ui';
import { useIntlLocale } from '@/i18n/LocaleProvider';
import { ApiError, apiSend } from '@/lib/api';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { useApiResource } from '@/lib/use-polled-resource';
import { formatSeedProgress, type SeedingSummary } from './seeding-format';

/** Кэшированный A2S-ответ из `a2s:status:<id>` — карта, слоты, пинг. */
interface A2SStatus {
  visible?: boolean;
  server_name?: string;
  map?: string | null;
  players?: number;
  max_players?: number;
  latency_ms?: number;
  queried_at?: string;
}

interface ServerFaction {
  team_id: number;
  faction: string;
}

interface Server {
  id: string;
  display_name: string;
  slug: string;
  status: string;
  created_at: string;
  updated_at: string;
  rcon_state: string | null;
  player_count: number | null;
  last_poll_at: string | null;
  tags?: string[];
  seeding: SeedingSummary | null;
  /** `external` — размещён вне панели, управляется только по RCON. */
  runtime?: string;
  a2s_status?: A2SStatus | null;
  /** Фракции открытого матча — «кто против кого» на карточке. */
  team_factions?: ServerFaction[];
}

interface ServersResponse {
  items: Server[];
  total: number;
}

const POLL_MS = 120_000;

/**
 * Состояние сервера словами. Точка состояния красит строку, но смысл несёт
 * подпись: правило «никогда только цветом» (§5 дизайн-системы) действует и
 * внутри таблицы. Неизвестное значение показывается как есть — так новый
 * статус из API виден оператору, а не превращается в пустую ячейку.
 */
const STATUS_LABEL: Record<string, string> = {
  pending: 'ожидает',
  installing: 'установка',
  ready: 'готов',
  starting: 'запускается',
  running: 'работает',
  stopping: 'останавливается',
  stopped: 'остановлен',
  failed: 'ошибка',
};

const STATUS_STATE: Record<string, StatusState> = {
  running: 'good',
  failed: 'crit',
  starting: 'warn',
  stopping: 'warn',
  installing: 'warn',
};

/** Состояние соединения RCON. Само слово «RCON» — технический идентификатор. */
const RCON_LABEL: Record<string, string> = {
  connected: 'подключён',
  disconnected: 'отключён',
};

/** Цветная полоса слева карточки: состояние сервера видно уже со скролла (подпись — в точке статуса). */
const STATUS_EDGE: Record<string, string> = {
  running: 'border-l-good',
  failed: 'border-l-crit',
  starting: 'border-l-warn',
  stopping: 'border-l-warn',
  installing: 'border-l-warn',
};

const LIFECYCLE_TONE = {
  start: 'border-good/50! bg-good/15! text-good-ink! hover:bg-good/25!',
  stop: 'border-crit/50! bg-crit/15! text-crit-ink! hover:bg-crit/25!',
  restart: 'border-warn/50! bg-warn/15! text-warn-ink! hover:bg-warn/25!',
} as const;

const ACTION_LABEL = {
  start: 'Пуск',
  stop: 'Стоп',
  restart: 'Рестарт',
} as const;

export default function ServersPage() {
  const locale = useIntlLocale();
  const {
    data,
    errorMessage: err,
    refresh: loadServers,
    setData,
  } = useApiResource<ServersResponse>('/api/v1/servers', { intervalMs: POLL_MS });
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [actingId, setActingId] = useState<string | null>(null);
  const [tagFilter, setTagFilter] = useState<string | null>(null);

  const onStatus = useCallback(
    (event: { data: { server_id: string; status: string } }) => {
      setData((prev) => {
        if (!prev) return prev;
        const idx = prev.items.findIndex((s) => s.id === event.data.server_id);
        if (idx < 0) return prev;
        const items = prev.items.map((server, index) =>
          index === idx ? { ...server, status: event.data.status } : server,
        );
        return { ...prev, items };
      });
    },
    [setData],
  );
  useLiveSubscription('server.status', onStatus);

  const onDeleted = useCallback(
    (event: { data: { server_id: string } }) => {
      setData((prev) => {
        if (!prev) return prev;
        const items = prev.items.filter((s) => s.id !== event.data.server_id);
        if (items.length === prev.items.length) return prev;
        return { items, total: items.length };
      });
    },
    [setData],
  );
  useLiveSubscription('server.deleted', onDeleted);

  const onRcon = useCallback(
    (event: { data: { server_id: string; state: string; player_count?: number } }) => {
      setData((prev) => {
        if (!prev) return prev;
        const idx = prev.items.findIndex((s) => s.id === event.data.server_id);
        if (idx < 0) return prev;
        const items = prev.items.map((server, index) =>
          index === idx
            ? {
                ...server,
                rcon_state: event.data.state,
                player_count:
                  event.data.player_count != null ? event.data.player_count : server.player_count,
              }
            : server,
        );
        return { ...prev, items };
      });
    },
    [setData],
  );
  useLiveSubscription('rcon.status', onRcon);

  const onSeeding = useCallback(
    (event: {
      data: {
        server_id: string;
        state: 'seeding' | 'live';
        current_players: number;
        live_at: number;
        progress_pct: number;
        started_at: string | null;
      };
    }) => {
      setData((prev) => {
        if (!prev) return prev;
        const idx = prev.items.findIndex((s) => s.id === event.data.server_id);
        if (idx < 0) return prev;
        const items = prev.items.map((server, index) =>
          index === idx
            ? {
                ...server,
                seeding: {
                  state: event.data.state,
                  current_players: event.data.current_players,
                  live_at: event.data.live_at,
                  progress_pct: event.data.progress_pct,
                  started_at: event.data.started_at,
                },
              }
            : server,
        );
        return { ...prev, items };
      });
    },
    [setData],
  );
  useLiveSubscription('server.seeding', onSeeding);

  const allTags = useMemo(() => {
    if (!data) return [];
    return Array.from(new Set(data.items.flatMap((s) => s.tags ?? [])));
  }, [data]);

  const rows = useMemo(() => {
    if (!data) return [];
    let filtered = data.items;
    if (tagFilter) {
      filtered = filtered.filter((s) => (s.tags ?? []).includes(tagFilter));
    }
    const needle = q.trim().toLowerCase();
    if (!needle) return filtered;
    return filtered.filter(
      (s) =>
        s.display_name.toLowerCase().includes(needle) ||
        s.slug.toLowerCase().includes(needle) ||
        s.id.toLowerCase().includes(needle),
    );
  }, [data, q, tagFilter]);

  async function runAction(id: string, action: 'start' | 'stop' | 'restart') {
    setActingId(`${id}:${action}`);
    setActionErr(null);
    try {
      await apiSend(`/api/v1/servers/${id}/${action}`, { method: 'POST', json: {} });
    } catch (e) {
      const body =
        e instanceof ApiError ? e.jsonBody<{ message?: string; error?: string }>() : null;
      const reason =
        e instanceof ApiError
          ? (body?.message ?? body?.error ?? `HTTP ${e.status}`)
          : (e as Error).message;
      setActionErr(`Не удалось выполнить «${ACTION_LABEL[action]}»: ${reason}`);
    } finally {
      setActingId(null);
    }
  }

  const filtered = q.trim() !== '' || tagFilter !== null;
  const resetFilters = () => {
    setQ('');
    setTagFilter(null);
  };

  const searchField = (
    <SearchField
      value={q}
      onCommit={setQ}
      label="Поиск серверов"
      placeholder="Поиск по имени, идентификатору или ID…"
      clearLabel="Очистить поиск"
    />
  );

  const tagSelect =
    allTags.length > 0 ? (
      <Select
        aria-label="Фильтр по тегу"
        value={tagFilter ?? ''}
        onChange={(e) => setTagFilter(e.target.value || null)}
      >
        <option value="">Все теги</option>
        {allTags.map((tag) => (
          <option key={tag} value={tag}>
            {tag}
          </option>
        ))}
      </Select>
    ) : undefined;

  const summary = data ? `Показано: ${rows.length} из ${data.total}` : undefined;
  const runningCount = data ? data.items.filter((s) => s.status === 'running').length : 0;
  const totalPlayers = data
    ? data.items.reduce(
        (sum, s) =>
          sum + (s.status === 'running' ? (s.a2s_status?.players ?? s.player_count ?? 0) : 0),
        0,
      )
    : 0;

  return (
    <PageContainer>
      <PageHeader
        title="Серверы"
        meta={
          data ? (
            <>
              <span className="text-good">работают: {runningCount}</span>
              <span className="text-sky-300">игроков на серверах: {totalPlayers}</span>
            </>
          ) : null
        }
        actions={
          <ButtonLink href="/servers/new" variant="primary">
            <PlusIcon />
            Добавить сервер
          </ButtonLink>
        }
      />

      {actionErr && <InlineBanner tone="crit" title={actionErr} />}

      {err && (
        <InlineBanner
          tone="crit"
          title="Не удалось получить список серверов"
          description={err}
          action={
            <Button
              onClick={() => {
                void loadServers();
              }}
            >
              Повторить
            </Button>
          }
        />
      )}

      {filtered ? (
        <Toolbar
          search={searchField}
          filters={tagSelect}
          summary={summary}
          onReset={resetFilters}
          resetLabel="Сбросить фильтры"
        />
      ) : (
        <Toolbar search={searchField} filters={tagSelect} summary={summary} />
      )}

      {!data ? (
        /* Список не загрузился — под полосой ошибки не место приглашению
           «установите первый сервер»: серверы, возможно, есть. */
        err ? null : (
          <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <li key={i} className="rounded-card border border-line bg-surface">
                <Skeleton variant="card" className="rounded-b-none" />
                <div className="space-y-2 p-4">
                  <Skeleton
                    variant="text"
                    width="60%"
                    label={i === 0 ? 'Загружается список серверов' : undefined}
                  />
                  <Skeleton variant="text" width="35%" />
                </div>
              </li>
            ))}
          </ul>
        )
      ) : rows.length === 0 ? (
        <Card>
          {data?.items.length ? (
            <EmptyState
              variant="filtered"
              title="Ничего не нашлось"
              description="По текущему запросу и фильтру подходящих серверов нет."
              action={<Button onClick={resetFilters}>Сбросить фильтры</Button>}
            />
          ) : (
            <EmptyState
              title="Серверов пока нет"
              description="Установите первый Squad-сервер или подключите уже работающий по RCON — он появится в этом списке."
              action={
                <ButtonLink href="/servers/new" variant="primary">
                  Добавить сервер
                </ButtonLink>
              }
            />
          )}
        </Card>
      ) : (
        /* Крупные карточки вместо таблицы: пейзаж карты и противостояние
           фракций читаются без захода на страницу сервера. */
        <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3" aria-label="Серверы">
          {rows.map((row) => (
            <ServerListCard
              key={row.id}
              server={row}
              actingId={actingId}
              locale={locale}
              onAction={runAction}
            />
          ))}
        </ul>
      )}
    </PageContainer>
  );
}

/**
 * Одна карточка сервера: пейзаж карты в шапке, «кто против кого» с флагами,
 * шкала заполнения и действия жизненного цикла. Шире и выше строки таблицы,
 * которую карточка заменила, — список читается как обзорная доска.
 */
function ServerListCard({
  server,
  actingId,
  locale,
  onAction,
}: {
  server: Server;
  actingId: string | null;
  locale: string;
  onAction: (id: string, action: 'start' | 'stop' | 'restart') => void;
}) {
  const isLive = server.status === 'running';
  const mapName = isLive ? mapBaseName(server.a2s_status?.map) : null;
  const gamemode = isLive ? layerGamemode(server.a2s_status?.map) : null;
  const players = server.a2s_status?.players ?? server.player_count;
  const maxPlayers = server.a2s_status?.max_players;
  const fillPct =
    isLive && players != null && maxPlayers ? Math.min(100, (players / maxPlayers) * 100) : null;
  const factions = server.team_factions ?? [];
  const team1 = factions.find((f) => f.team_id === 1)?.faction ?? null;
  const team2 = factions.find((f) => f.team_id === 2)?.faction ?? null;

  return (
    <li
      className={`flex flex-col overflow-hidden rounded-card border border-l-4 border-line bg-surface transition-colors hover:border-line-2 ${
        STATUS_EDGE[server.status] ?? 'border-l-line-2'
      }`}
    >
      <Link
        href={`/servers/${server.id}`}
        aria-label={`Сервер ${server.display_name}`}
        className="block no-underline"
      >
        <MapArt map={server.a2s_status?.map} className="h-36 w-full">
          {/* Градиент для читаемости подписей поверх пейзажа. */}
          <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/20 to-transparent" />
          <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 p-3">
            <div className="min-w-0">
              <p className="truncate text-lg font-semibold text-white">
                {mapName ?? 'Карта не выбрана'}
              </p>
              {gamemode ? (
                <p className="text-xs font-medium uppercase tracking-[0.08em] text-white/70">
                  {gamemode}
                </p>
              ) : null}
            </div>
            <span
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-sm px-2 py-1 text-xs font-semibold backdrop-blur-sm ${
                isLive ? 'bg-good/25 text-white' : 'bg-black/40 text-white/80'
              }`}
            >
              <StatusDot
                state={STATUS_STATE[server.status] ?? 'idle'}
                label={STATUS_LABEL[server.status] ?? server.status}
                size="sm"
              />
            </span>
          </div>
        </MapArt>
      </Link>

      <div className="flex flex-1 flex-col gap-3 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <Link
              href={`/servers/${server.id}`}
              className="block truncate text-base font-semibold text-ink no-underline hover:text-accent"
            >
              {server.display_name}
            </Link>
            <p className="flex flex-wrap items-center gap-2 font-mono text-xs text-ink-3">
              {server.slug}
              {server.runtime === 'external' ? (
                <Badge tone="accent" size="sm" title="Размещён вне панели; управление через RCON">
                  внешний
                </Badge>
              ) : null}
            </p>
          </div>
          <span
            className={`inline-flex shrink-0 items-center gap-1.5 text-lg font-semibold tabular-nums ${
              fillPct === null
                ? 'text-ink'
                : fillPct >= 95
                  ? 'text-crit'
                  : fillPct >= 75
                    ? 'text-warn-ink'
                    : 'text-good'
            }`}
          >
            <UsersIcon className="size-5" />
            {isLive ? `${players ?? '—'}${maxPlayers ? `/${maxPlayers}` : ''}` : '—'}
          </span>
        </div>

        {/* Противостояние фракций: флаг + название с каждой стороны. */}
        {isLive && (team1 || team2) ? (
          <div className="flex items-center justify-between gap-2 rounded-ctl border border-line bg-raised px-3 py-2">
            <span className="flex min-w-0 items-center gap-2">
              <FactionFlag faction={team1} className="h-4 w-7" />
              <span
                className="truncate text-sm font-semibold text-sky-300"
                title={team1 ?? undefined}
              >
                {team1 ?? '—'}
              </span>
            </span>
            <span className="shrink-0 font-mono text-xs font-semibold text-ink-4">VS</span>
            <span className="flex min-w-0 items-center gap-2">
              <span
                className="truncate text-sm font-semibold text-red-300"
                title={team2 ?? undefined}
              >
                {team2 ?? '—'}
              </span>
              <FactionFlag faction={team2} className="h-4 w-7" />
            </span>
          </div>
        ) : null}

        {fillPct !== null ? (
          <div
            role="img"
            aria-label={`Заполнено ${players} из ${maxPlayers} слотов`}
            className="h-1.5 overflow-hidden rounded-full bg-raised"
          >
            <div
              className={`h-full rounded-full transition-[width] duration-500 ${
                fillPct >= 95 ? 'bg-crit' : fillPct >= 75 ? 'bg-warn' : 'bg-accent'
              }`}
              style={{ width: `${fillPct}%` }}
            />
          </div>
        ) : null}

        {(server.tags ?? []).length > 0 ? (
          <div className="flex flex-wrap gap-1">
            {(server.tags ?? []).map((tag) => (
              <Badge key={tag} size="sm">
                {tag}
              </Badge>
            ))}
          </div>
        ) : null}

        <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-3">
          {server.rcon_state ? (
            <StatusDot
              state={server.rcon_state === 'connected' ? 'good' : 'idle'}
              label={`RCON: ${RCON_LABEL[server.rcon_state] ?? server.rcon_state}`}
              size="sm"
            />
          ) : null}
          {server.last_poll_at ? (
            <span>опрос {formatClock(server.last_poll_at, locale) ?? '—'}</span>
          ) : null}
          {server.seeding?.state === 'seeding' ? (
            <span className="font-medium text-warn-ink">
              Сидинг {formatSeedProgress(server.seeding.current_players, server.seeding.live_at)}
            </span>
          ) : null}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-line pt-3">
          {server.runtime === 'external' ? (
            // Жизненный цикл внешнего сервера панели не принадлежит —
            // кнопок пуска и остановки у него нет.
            <ButtonLink href={`/servers/${server.id}`} size="sm" variant="plain">
              Открыть
            </ButtonLink>
          ) : (
            <ActionButtons
              status={server.status}
              id={server.id}
              actingKey={actingId}
              run={onAction}
            />
          )}
        </div>
      </div>
    </li>
  );
}

function ActionButtons({
  status,
  id,
  actingKey,
  run,
}: {
  status: string;
  id: string;
  actingKey: string | null;
  run: (id: string, action: 'start' | 'stop' | 'restart') => void;
}) {
  const canStart = status !== 'running' && status !== 'starting' && status !== 'installing';
  const canStop = status === 'running' || status === 'starting';
  return (
    <div className="flex items-center gap-1">
      <Button
        size="sm"
        className={LIFECYCLE_TONE.start}
        disabled={!canStart || !!actingKey}
        loading={actingKey === `${id}:start`}
        onClick={() => run(id, 'start')}
      >
        {ACTION_LABEL.start}
      </Button>
      <Button
        size="sm"
        className={LIFECYCLE_TONE.stop}
        disabled={!canStop || !!actingKey}
        loading={actingKey === `${id}:stop`}
        onClick={() => run(id, 'stop')}
      >
        {ACTION_LABEL.stop}
      </Button>
      <Button
        size="sm"
        className={LIFECYCLE_TONE.restart}
        disabled={!canStop || !!actingKey}
        loading={actingKey === `${id}:restart`}
        onClick={() => run(id, 'restart')}
      >
        {ACTION_LABEL.restart}
      </Button>
      <ButtonLink href={`/servers/${id}`} size="sm" variant="plain">
        Открыть
      </ButtonLink>
    </div>
  );
}
