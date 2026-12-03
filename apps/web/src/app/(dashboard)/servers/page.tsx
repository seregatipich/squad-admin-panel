'use client';
import type { PermissionKey } from '@squad/shared-config/permissions';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { FactionFlag } from '@/components/FactionFlag';
import { layerGamemode, MapArt, mapBaseName } from '@/components/MapArt';
import {
  AlertDialog,
  Button,
  ButtonLink,
  Card,
  EmptyState,
  InlineBanner,
  PageContainer,
  PageHeader,
  PlusIcon,
  SearchField,
  SegmentedControl,
  Skeleton,
  StatTile,
  type StatusState,
  Toolbar,
  UsersIcon,
} from '@/components/ui';
import { apiResult } from '@/lib/api';
import { usePolledResource } from '@/lib/use-polled-resource';
import { fetchServerRows, seedingOf } from '../dashboard/server-rows';
import type { ServerRow } from '../dashboard/types';
import { lifecycleConfirmBody } from './lifecycle-confirm';
import { formatSeedProgress } from './seeding-format';
import { describeServerApiError } from './server-errors';
import { useServerPermissions } from './use-server-permissions';

type Server = ServerRow;

const POLL_MS = 30_000;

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
  failed: 'упал или не запустился',
};

const STATUS_STATE: Record<string, StatusState> = {
  running: 'good',
  failed: 'crit',
  starting: 'warn',
  stopping: 'warn',
  installing: 'warn',
};

/** Точка на тёмной миниатюре: класс целиком, чтобы Tailwind его увидел. */
const STATUS_DOT: Record<StatusState, string> = {
  good: 'bg-good',
  warn: 'bg-warn',
  crit: 'bg-crit',
  idle: 'bg-white/70',
};

type LifecycleAction = 'start' | 'stop' | 'restart';

const ACTION_LABEL: Record<LifecycleAction, string> = {
  start: 'Пуск',
  stop: 'Стоп',
  restart: 'Рестарт',
};

/** Право панели на каждое действие жизненного цикла (то же проверяет API). */
const ACTION_PERMISSION: Record<LifecycleAction, PermissionKey> = {
  start: 'server:start',
  stop: 'server:stop',
  restart: 'server:restart',
};

/** Статус, в который карточка переводит сервер сразу после принятого запроса. */
const OPTIMISTIC_STATUS: Record<LifecycleAction, string> = {
  start: 'starting',
  stop: 'stopping',
  restart: 'starting',
};

/** Игроки на сервере сейчас: A2S точнее RCON-опроса, RCON — запасной источник. */
function onlinePlayers(server: Server): number | null {
  if (server.status !== 'running') return null;
  return server.live?.players ?? null;
}

/** Server states with a coloured left edge on the card; the status pill on the card carries the same state as text. */
const STATUS_EDGE: Record<string, string> = {
  running: 'shadow-[inset_4px_0_0_var(--color-good)]',
  failed: 'shadow-[inset_4px_0_0_var(--color-crit)]',
  starting: 'shadow-[inset_4px_0_0_var(--color-warn)]',
  stopping: 'shadow-[inset_4px_0_0_var(--color-warn)]',
  installing: 'shadow-[inset_4px_0_0_var(--color-warn)]',
};

/** Группа для переключателя списка: как Live / Stopped у Modal, плюс «внимание» для установки и сбоев. */
type StatusGroup = 'all' | 'live' | 'idle' | 'attention';

function statusGroup(status: string): Exclude<StatusGroup, 'all'> {
  if (status === 'running') return 'live';
  if (status === 'stopped' || status === 'ready') return 'idle';
  return 'attention';
}

export default function ServersPage() {
  const {
    data,
    errorMessage: err,
    refresh: loadServers,
    setData,
  } = usePolledResource<{ items: ServerRow[] }>('servers:list', fetchServerRows, {
    intervalMs: POLL_MS,
  });
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [actingId, setActingId] = useState<string | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<{
    server: Server;
    action: 'stop' | 'restart';
  } | null>(null);
  const { can } = useServerPermissions();
  const [statusFilter, setStatusFilter] = useState<StatusGroup>('all');

  const matched = useMemo(() => {
    if (!data) return [];
    const needle = q.trim().toLowerCase();
    if (!needle) return data.items;
    return data.items.filter(
      (s) => s.display_name.toLowerCase().includes(needle) || s.id.toLowerCase().includes(needle),
    );
  }, [data, q]);

  const rows = useMemo(() => {
    if (statusFilter === 'all') return matched;
    return matched.filter((server) => statusGroup(server.status) === statusFilter);
  }, [matched, statusFilter]);

  const groupCount = useMemo(() => {
    const counts = { live: 0, idle: 0, attention: 0 };
    for (const server of matched) counts[statusGroup(server.status)] += 1;
    return counts;
  }, [matched]);

  async function runAction(id: string, action: LifecycleAction) {
    setActingId(`${id}:${action}`);
    setActionErr(null);
    try {
      const res = await apiResult<unknown>(`/api/v1/servers/${id}/${action}`, {
        method: 'POST',
        json: {},
        discardBody: true,
      });
      if (!res.ok) {
        setActionErr(
          `Не удалось выполнить «${ACTION_LABEL[action]}»: ${describeServerApiError(res.error)}`,
        );
      } else {
        // The list polls every two minutes: flip the status now so the
        // opposite button is disabled at once, then let the API confirm it.
        setData((prev) =>
          prev
            ? {
                ...prev,
                items: prev.items.map((server) =>
                  server.id === id ? { ...server, status: OPTIMISTIC_STATUS[action] } : server,
                ),
              }
            : prev,
        );
      }
    } catch (e) {
      setActionErr(`Не удалось выполнить «${ACTION_LABEL[action]}»: ${describeServerApiError(e)}`);
    }
    await loadServers();
    setActingId(null);
  }

  /** Стоп и рестарт выбивают игроков с сервера, поэтому идут через подтверждение. */
  function requestAction(server: Server, action: LifecycleAction) {
    if (action === 'start') {
      void runAction(server.id, action);
      return;
    }
    setPendingConfirm({ server, action });
  }

  const filtered = q.trim() !== '' || statusFilter !== 'all';
  const resetFilters = () => {
    setQ('');
    setStatusFilter('all');
  };

  const searchField = (
    <SearchField
      value={q}
      onCommit={setQ}
      label="Поиск серверов"
      placeholder="Поиск по имени или ID…"
      clearLabel="Очистить поиск"
    />
  );

  const summary = data ? `Показано: ${rows.length} из ${data.items.length}` : undefined;
  const fleet = data?.items ?? [];
  const runningCount = fleet.filter((server) => server.status === 'running').length;
  const playersOnline = fleet.reduce((sum, server) => sum + (onlinePlayers(server) ?? 0), 0);
  const attentionCount = fleet.filter(
    (server) => statusGroup(server.status) === 'attention',
  ).length;

  return (
    <PageContainer>
      <PageHeader
        title="Серверы"
        subtitle="Состояние, карта и слоты каждого сервера."
        actions={
          <ButtonLink href="/servers/new" variant="primary">
            <PlusIcon />
            Добавить сервер
          </ButtonLink>
        }
      />

      {data ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatTile
            size="sm"
            label="Всего"
            value={fleet.length}
            tone="neutral"
            tint={statusFilter === 'all' ? 'indigo' : undefined}
            onClick={() => setStatusFilter('all')}
            actionLabel={`Показать все серверы, ${fleet.length}`}
          />
          <StatTile
            size="sm"
            label="Работают"
            value={runningCount}
            tone="good"
            tint={statusFilter === 'live' ? 'emerald' : undefined}
            onClick={() => setStatusFilter('live')}
            actionLabel={`Показать работающие серверы, ${runningCount}`}
          />
          <StatTile
            size="sm"
            label="Игроки онлайн"
            value={playersOnline}
            tone="accent"
            hint="только на работающих"
          />
          <StatTile
            size="sm"
            label="Внимание"
            value={attentionCount}
            tone={attentionCount > 0 ? 'crit' : 'neutral'}
            tint={statusFilter === 'attention' ? 'amber' : undefined}
            onClick={() => setStatusFilter('attention')}
            actionLabel={`Показать серверы, требующие внимания, ${attentionCount}`}
          />
        </div>
      ) : null}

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
          summary={summary}
          onReset={resetFilters}
          resetLabel="Сбросить фильтры"
        />
      ) : (
        <Toolbar search={searchField} summary={summary} />
      )}

      {data ? (
        <SegmentedControl
          ariaLabel="Состояние серверов"
          value={statusFilter}
          onChange={(value) => setStatusFilter(value as StatusGroup)}
          items={[
            { value: 'all', label: 'Все', badge: matched.length },
            { value: 'live', label: 'Работают', badge: groupCount.live },
            { value: 'idle', label: 'Остановлены', badge: groupCount.idle },
            { value: 'attention', label: 'Внимание', badge: groupCount.attention },
          ]}
        />
      ) : null}

      {!data ? (
        /* Список не загрузился — под полосой ошибки не место приглашению
           «установите первый сервер»: серверы, возможно, есть. */
        err ? null : (
          <ul className="overflow-hidden rounded-card border border-line bg-surface">
            {[0, 1, 2].map((i) => (
              <li key={i} className="flex gap-3 border-b border-line p-3 last:border-b-0">
                <Skeleton variant="card" className="h-16 w-28 shrink-0 rounded-ctl" />
                <div className="flex flex-1 flex-col justify-center gap-2">
                  <Skeleton
                    variant="text"
                    width="40%"
                    label={i === 0 ? 'Загружается список серверов' : undefined}
                  />
                  <Skeleton variant="text" width="24%" />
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
        /* Плотный список, как таблица сервисов Render: миниатюра карты,
           состояние и действия в одной строке. */
        <ul
          className="overflow-hidden rounded-card border border-line bg-surface"
          aria-label="Серверы"
        >
          {rows.map((row) => (
            <ServerListCard
              key={row.id}
              server={row}
              actingId={actingId}
              can={can}
              onAction={requestAction}
            />
          ))}
        </ul>
      )}

      <AlertDialog
        open={pendingConfirm !== null}
        onClose={() => setPendingConfirm(null)}
        title={pendingConfirm?.action === 'restart' ? 'Перезапустить сервер' : 'Остановить сервер'}
        body={
          pendingConfirm
            ? lifecycleConfirmBody(
                pendingConfirm.server.display_name,
                pendingConfirm.action,
                onlinePlayers(pendingConfirm.server),
              )
            : ''
        }
        confirmLabel={pendingConfirm?.action === 'restart' ? 'Перезапустить' : 'Остановить'}
        onConfirm={() => {
          if (!pendingConfirm) return;
          const { server, action } = pendingConfirm;
          setPendingConfirm(null);
          void runAction(server.id, action);
        }}
      />
    </PageContainer>
  );
}

/** Строка списка: миниатюра карты, имя, слоты и действия — как строка сервиса в Render. */
function ServerListCard({
  server,
  actingId,
  can,
  onAction,
}: {
  server: Server;
  actingId: string | null;
  can: (permission: PermissionKey) => boolean;
  onAction: (server: Server, action: LifecycleAction) => void;
}) {
  const isLive = server.status === 'running';
  const live = isLive ? server.live : null;
  const layer = live?.layer || null;
  const mapName = layer ? mapBaseName(layer) : null;
  const gamemode = layer ? layerGamemode(layer) : null;
  const players = live?.players ?? null;
  const maxPlayers = live?.max_players || undefined;
  const fillPct =
    live && live.max_players > 0 ? Math.min(100, (live.players / live.max_players) * 100) : null;
  const seed = isLive ? seedingOf(server) : null;
  const factions = live?.teams ?? [];
  const team1 = factions.find((f) => f.team_id === 1)?.faction ?? null;
  const team2 = factions.find((f) => f.team_id === 2)?.faction ?? null;

  return (
    <li
      className={`border-b border-line transition-colors last:border-b-0 hover:bg-raised/40 ${
        STATUS_EDGE[server.status] ?? ''
      }`}
    >
      <div className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center">
        <Link
          href={`/servers/${server.id}`}
          className="relative block h-20 w-full shrink-0 overflow-hidden rounded-ctl no-underline sm:h-16 sm:w-36"
        >
          {/* Видимые подписи (карта, статус) остаются частью имени ссылки (WCAG 2.5.3):
              aria-label заменил бы их, поэтому имя сервера добавлено скрытым текстом. */}
          <span className="sr-only">{`Сервер ${server.display_name}: `}</span>
          <MapArt map={layer} className="h-full w-full">
            <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/25 to-black/10" />
            <div className="absolute inset-0 flex flex-col justify-between p-2">
              <span className="inline-flex w-fit items-center gap-1.5 rounded-sm bg-black/55 px-1.5 py-0.5 text-2xs font-semibold text-white backdrop-blur-sm">
                <span
                  aria-hidden
                  className={`size-1.5 rounded-full ${
                    STATUS_DOT[STATUS_STATE[server.status] ?? 'idle']
                  }`}
                />
                {STATUS_LABEL[server.status] ?? server.status}
              </span>
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-white">
                  {mapName ?? 'Карта не выбрана'}
                </p>
                {gamemode ? (
                  <p className="truncate text-2xs font-medium uppercase tracking-[0.08em] text-white/70">
                    {gamemode}
                  </p>
                ) : null}
              </div>
            </div>
          </MapArt>
        </Link>

        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <Link
                href={`/servers/${server.id}`}
                className="block truncate text-base font-semibold text-ink no-underline hover:text-accent pointer-coarse:-my-2 pointer-coarse:py-2"
              >
                {server.display_name}
              </Link>
              <p className="flex flex-wrap items-center gap-2 font-mono text-2xs text-ink-3">
                {serverMeta(server)}
              </p>
            </div>
            <span className="inline-flex shrink-0 items-center gap-1.5 text-sm font-semibold tabular-nums text-ink">
              <UsersIcon className="size-4 text-ink-3" />
              {isLive ? `${players ?? '—'}${maxPlayers ? `/${maxPlayers}` : ''}` : '—'}
            </span>
          </div>

          {isLive && (team1 || team2) ? (
            <div className="flex items-center gap-2 text-[13px] text-ink-2">
              <span className="flex min-w-0 items-center gap-1.5">
                <FactionFlag faction={team1} className="h-3.5 w-6" />
                <span className="truncate font-medium" title={team1 ?? undefined}>
                  {team1 ?? '—'}
                </span>
              </span>
              <span className="shrink-0 font-mono text-2xs font-semibold text-ink-4">VS</span>
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate font-medium" title={team2 ?? undefined}>
                  {team2 ?? '—'}
                </span>
                <FactionFlag faction={team2} className="h-3.5 w-6" />
              </span>
            </div>
          ) : null}

          {fillPct !== null ? (
            <div
              role="img"
              aria-label={`Заполнено ${players} из ${maxPlayers} слотов`}
              className="h-1 overflow-hidden rounded-full bg-raised"
            >
              <div
                className={`h-full rounded-full transition-[width] duration-500 ${
                  fillPct >= 95 ? 'bg-crit' : fillPct >= 75 ? 'bg-warn' : 'bg-accent'
                }`}
                style={{ width: `${fillPct}%` }}
              />
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-ink-3">
            {live?.stale ? (
              <span className="font-medium text-warn-ink">нет связи с мостом</span>
            ) : null}
            {server.memory_max_mb ? (
              <span>память до {formatMemory(server.memory_max_mb)}</span>
            ) : null}
            {live && live.public_queue + live.reserved_queue > 0 ? (
              <span>очередь {live.public_queue + live.reserved_queue}</span>
            ) : null}
            {seed ? (
              <span className="font-medium text-warn-ink">
                Сидинг {formatSeedProgress(seed.current, seed.liveAt)}
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center justify-end sm:border-l sm:border-line sm:pl-3">
          <ActionButtons
            server={server}
            actingKey={actingId}
            can={can}
            run={(action) => onAction(server, action)}
          />
        </div>
      </div>
    </li>
  );
}

function ActionButtons({
  server,
  actingKey,
  can,
  run,
}: {
  server: Server;
  actingKey: string | null;
  can: (permission: PermissionKey) => boolean;
  run: (action: LifecycleAction) => void;
}) {
  const { id, status } = server;
  const canStart = status === 'stopped' || status === 'failed';
  const canStop = status === 'running' || status === 'starting';
  const enabled: Record<LifecycleAction, boolean> = {
    start: canStart,
    stop: canStop,
    restart: canStop,
  };
  return (
    <div className="flex items-center gap-1">
      {(['start', 'stop', 'restart'] as const)
        .filter((action) => can(ACTION_PERMISSION[action]))
        .map((action) => (
          <Button
            key={action}
            size="sm"
            disabled={!enabled[action] || !!actingKey}
            loading={actingKey === `${id}:${action}`}
            onClick={() => run(action)}
          >
            {ACTION_LABEL[action]}
          </Button>
        ))}
      <ButtonLink href={`/servers/${id}`} size="sm" variant="plain">
        Открыть
      </ButtonLink>
    </div>
  );
}

/** `8192` MiB → «8 ГБ». */
function formatMemory(mib: number): string {
  return mib % 1024 === 0 ? `${mib / 1024} ГБ` : `${mib} МБ`;
}

/** Slot, game port and build: what the backend knows about the server's place on the host. */
function serverMeta(server: Server): string {
  const parts: string[] = [];
  if (server.slot !== null) parts.push(`слот ${server.slot}`);
  if (server.ports) parts.push(`порт ${server.ports.game}`);
  if (server.build_id) parts.push(`сборка ${server.build_id}`);
  return parts.join(' · ');
}
