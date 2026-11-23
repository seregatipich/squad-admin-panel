'use client';
import Link from 'next/link';
import { memo, useCallback, useSyncExternalStore } from 'react';
import { FactionFlag } from '@/components/FactionFlag';
import { layerGamemode, MapArt, mapBaseName } from '@/components/MapArt';
import {
  Button,
  ButtonLink,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  InlineBanner,
  ListCheckIcon,
  PlusIcon,
  Skeleton,
  StatusDot,
  type StatusState,
  TemplateIcon,
} from '@/components/ui';
import {
  readServerCardsLayoutPreference,
  resolveServerCardsLayout,
  type ServerCardsLayout,
  subscribeServerCardsLayoutPreference,
  writeServerCardsLayoutPreference,
} from './server-cards-layout';
import { partitionFleetForDashboard } from './server-fleet-priority';
import type { ServerRow } from './types';

interface StatusStyle {
  label: string;
  state: StatusState;
}

const SERVER_STATUS: Record<string, StatusStyle> = {
  running: { label: 'Работает', state: 'good' },
  starting: { label: 'Запускается', state: 'warn' },
  stopping: { label: 'Остановка', state: 'warn' },
  installing: { label: 'Установка', state: 'warn' },
  ready: { label: 'Готов', state: 'idle' },
  stopped: { label: 'Остановлен', state: 'idle' },
  pending: { label: 'Ожидает', state: 'idle' },
  failed: { label: 'Сбой', state: 'crit' },
};

const RCON_STATUS: Record<string, StatusStyle> = {
  connected: { label: 'Подключён', state: 'good' },
  authenticating: { label: 'Аутентификация', state: 'warn' },
  reconnecting: { label: 'Переподключение', state: 'warn' },
  disconnected: { label: 'Отключён', state: 'crit' },
  failed: { label: 'Сбой', state: 'crit' },
  not_polled: { label: 'Не опрашивается', state: 'idle' },
};

const LAYOUT_TOGGLE_ON = 'bg-raised text-ink ring-1 ring-line-2';
const LAYOUT_TOGGLE_OFF = 'text-ink-3 hover:bg-raised/60 hover:text-ink-2';

function useServerCardsLayoutPreference(): [
  ServerCardsLayout | null,
  (layout: ServerCardsLayout) => void,
] {
  const preference = useSyncExternalStore(
    subscribeServerCardsLayoutPreference,
    readServerCardsLayoutPreference,
    () => null,
  );
  const setPreference = useCallback((layout: ServerCardsLayout) => {
    writeServerCardsLayoutPreference(layout);
  }, []);
  return [preference, setPreference];
}

function ServerCardsLayoutToggle({
  layout,
  onTiles,
  onList,
}: {
  layout: ServerCardsLayout;
  onTiles: () => void;
  onList: () => void;
}) {
  const btn =
    'inline-flex size-7 items-center justify-center rounded-[5px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent pointer-coarse:size-10';
  return (
    <fieldset
      aria-label="Вид серверов"
      className="flex gap-0.5 rounded-ctl border border-line p-0.5"
    >
      <button
        type="button"
        className={`${btn} ${layout === 'tiles' ? LAYOUT_TOGGLE_ON : LAYOUT_TOGGLE_OFF}`}
        aria-pressed={layout === 'tiles'}
        aria-label="Плитки"
        title="Плитки"
        onClick={onTiles}
      >
        <TemplateIcon className="size-3.5" aria-hidden />
      </button>
      <button
        type="button"
        className={`${btn} ${layout === 'list' ? LAYOUT_TOGGLE_ON : LAYOUT_TOGGLE_OFF}`}
        aria-pressed={layout === 'list'}
        aria-label="Список"
        title="Список"
        onClick={onList}
      >
        <ListCheckIcon className="size-3.5" aria-hidden />
      </button>
    </fieldset>
  );
}

function featuredTileGridClassName(count: number): string {
  return count === 1 ? 'grid grid-cols-1 gap-3' : 'grid grid-cols-1 gap-3 sm:grid-cols-2';
}

function tileGridClassName(count: number): string {
  return `${featuredTileGridClassName(count)} p-3`;
}

function PrioritizedServerTiles({
  featured,
  deprioritized,
}: {
  featured: ServerRow[];
  deprioritized: ServerRow[];
}) {
  return (
    <ul
      className="flex flex-col gap-2 p-3"
      aria-label="Серверы"
      data-testid="server-tiles-prioritized"
    >
      <li>
        <ul className={featuredTileGridClassName(featured.length)} aria-label="Активные серверы">
          {featured.map((s, index) => (
            <ServerTile
              key={s.id}
              server={s}
              span={
                featured.length > 1 && featured.length % 2 === 1 && index === featured.length - 1
              }
            />
          ))}
        </ul>
      </li>
      {deprioritized.length > 0 ? (
        <li>
          <ul
            className="grid grid-cols-[repeat(auto-fit,minmax(11rem,1fr))] gap-2"
            aria-label="Остановленные серверы"
            data-testid="server-tiles-compact"
          >
            {deprioritized.map((s) => (
              <ServerTile key={s.id} server={s} compact />
            ))}
          </ul>
        </li>
      ) : null}
    </ul>
  );
}

function PrioritizedServerList({
  featured,
  deprioritized,
}: {
  featured: ServerRow[];
  deprioritized: ServerRow[];
}) {
  return (
    <ul className="divide-y divide-line" aria-label="Серверы" data-testid="server-list-prioritized">
      {featured.map((s) => (
        <ServerListRow key={s.id} server={s} />
      ))}
      {deprioritized.length > 0 ? (
        <>
          <li className="bg-raised/30 px-4 py-1.5 text-2xs font-medium uppercase tracking-[0.08em] text-ink-4">
            Остановленные
          </li>
          {deprioritized.map((s) => (
            <ServerListRow key={s.id} server={s} compact />
          ))}
        </>
      ) : null}
    </ul>
  );
}

/**
 * Обзор парка.
 *
 * По умолчанию четыре сервера и меньше — плитки, пять и больше — строки.
 * Оператор может зафиксировать вид; выбор хранится в браузере. Порядок — как отдал API.
 */
export const ServerCards = memo(function ServerCards({
  servers,
  loading,
  error,
  onRefresh,
}: {
  servers: ServerRow[];
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
}) {
  const [layoutPreference, setLayoutPreference] = useServerCardsLayoutPreference();
  const showServers = !loading && !error && servers.length > 0;
  const layout = resolveServerCardsLayout(servers.length || 1, layoutPreference);
  const skeletonLayout = resolveServerCardsLayout(1, layoutPreference);
  const fleet = partitionFleetForDashboard(servers);

  return (
    <Card as="section" padding="none">
      <CardHeader
        title="Серверы"
        count={servers.length === 0 ? undefined : servers.length}
        // Заголовок не сжимается до «С» (на 390 его съедали кнопки): строка заголовка не ужимается,
        // а если с кнопками не влезает, кнопки переносятся под него.
        className="[&>div:first-child]:flex-wrap [&>div:first-child>div:first-child]:shrink-0"
        actions={
          <>
            {showServers ? (
              <ServerCardsLayoutToggle
                layout={layout}
                onTiles={() => setLayoutPreference('tiles')}
                onList={() => setLayoutPreference('list')}
              />
            ) : null}
            {/* До 640px — только «+»: подпись в aria-label и title. */}
            <ButtonLink
              href="/servers/new"
              size="sm"
              aria-label="Добавить сервер"
              title="Добавить сервер"
              className="max-sm:px-1.5"
            >
              <PlusIcon />
              <span className="max-sm:hidden">Добавить сервер</span>
            </ButtonLink>
            <ButtonLink href="/servers" variant="plain" size="sm">
              Все серверы
            </ButtonLink>
          </>
        }
      />
      {error ? (
        <CardBody>
          <InlineBanner
            tone="crit"
            title="Список серверов не загрузился"
            description={error}
            action={
              <Button size="sm" onClick={onRefresh}>
                Повторить
              </Button>
            }
          />
        </CardBody>
      ) : loading ? (
        skeletonLayout === 'tiles' ? (
          <ul className={tileGridClassName(2)}>
            {[0, 1].map((i) => (
              <li key={i} className="overflow-hidden rounded-card border border-line">
                <Skeleton variant="card" className="h-28 rounded-b-none" />
                <div className="space-y-2 p-3">
                  <Skeleton variant="text" width="50%" />
                  <Skeleton
                    variant="text"
                    width="35%"
                    label={i === 0 ? 'Загружаем список серверов' : undefined}
                  />
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <ul className="divide-y divide-line">
            {[0, 1, 2].map((i) => (
              <li key={i} className="flex items-center gap-4 px-4 py-3">
                <div className="min-w-0 flex-1 space-y-2">
                  <Skeleton variant="text" width="40%" />
                  <Skeleton
                    variant="text"
                    width="55%"
                    label={i === 0 ? 'Загружаем список серверов' : undefined}
                  />
                </div>
                <Skeleton variant="text" width="3rem" />
              </li>
            ))}
          </ul>
        )
      ) : servers.length === 0 ? (
        <EmptyState
          title="Серверов нет"
          description="Установите первый сервер — он появится здесь вместе со статусом и числом игроков."
          action={
            <ButtonLink href="/servers/new" variant="primary" size="sm">
              Установить первый
            </ButtonLink>
          }
        />
      ) : layout === 'tiles' ? (
        fleet.emphasizeFeatured ? (
          <PrioritizedServerTiles featured={fleet.featured} deprioritized={fleet.deprioritized} />
        ) : (
          <ul className={tileGridClassName(servers.length)} aria-label="Серверы">
            {servers.map((s) => (
              <ServerTile key={s.id} server={s} />
            ))}
          </ul>
        )
      ) : fleet.emphasizeFeatured ? (
        <PrioritizedServerList featured={fleet.featured} deprioritized={fleet.deprioritized} />
      ) : (
        <ul className="divide-y divide-line" aria-label="Серверы">
          {servers.map((s) => (
            <ServerListRow key={s.id} server={s} />
          ))}
        </ul>
      )}
    </Card>
  );
});

function glance(server: ServerRow) {
  const status = SERVER_STATUS[server.status] ?? {
    label: server.status,
    state: 'idle' as StatusState,
  };
  const isLive = server.status === 'running';
  const rcon = isLive
    ? (RCON_STATUS[server.rcon_state ?? 'not_polled'] ?? {
        label: server.rcon_state ?? 'неизвестно',
        state: 'idle' as StatusState,
      })
    : { label: '—', state: 'idle' as StatusState };
  const factions = server.team_factions ?? [];
  const players = server.a2s_status?.players ?? server.player_count;
  const maxPlayers = server.a2s_status?.max_players;
  return {
    status,
    isLive,
    mapName: isLive ? mapBaseName(server.a2s_status?.map) : null,
    gamemode: isLive ? layerGamemode(server.a2s_status?.map) : null,
    players,
    maxPlayers,
    fillPct:
      isLive && players != null && maxPlayers ? Math.min(100, (players / maxPlayers) * 100) : null,
    team1: factions.find((f) => f.team_id === 1)?.faction ?? null,
    team2: factions.find((f) => f.team_id === 2)?.faction ?? null,
    seeding: server.seeding?.state === 'seeding' ? server.seeding : null,
    rconProblem: isLive && rcon.state !== 'good',
    rcon,
  };
}

function PlayerCount({
  isLive,
  players,
  maxPlayers,
}: {
  isLive: boolean;
  players: number | null | undefined;
  maxPlayers: number | undefined;
}) {
  if (!isLive) return <span className="text-ink-3">—</span>;
  return (
    <>
      {players ?? '—'}
      {maxPlayers ? <span className="font-normal text-ink-3">/{maxPlayers}</span> : null}
    </>
  );
}

function FillBar({ pct }: { pct: number }) {
  return (
    <span aria-hidden="true" className="block h-1 overflow-hidden rounded-full bg-raised">
      <span
        className={`block h-full rounded-full ${
          pct >= 95 ? 'bg-crit' : pct >= 75 ? 'bg-warn' : 'bg-accent'
        }`}
        style={{ width: `${pct}%` }}
      />
    </span>
  );
}

/** Полоска заполнения: на плитках всегда занимает одну строку, даже без игроков. */
function FillBarTrack({ pct }: { pct: number | null }) {
  return (
    <span aria-hidden={pct === null} className="block h-1 overflow-hidden rounded-full bg-raised">
      {pct !== null ? (
        <span
          className={`block h-full rounded-full ${
            pct >= 95 ? 'bg-crit' : pct >= 75 ? 'bg-warn' : 'bg-accent'
          }`}
          style={{ width: `${pct}%` }}
        />
      ) : null}
    </span>
  );
}

function factionMatchupLabel(team1: string | null, team2: string | null): string {
  return `${team1 ?? '—'} VS ${team2 ?? '—'}`;
}

function ServerNotes({
  server,
  view,
  reserveLayout = false,
}: {
  server: ServerRow;
  view: ReturnType<typeof glance>;
  reserveLayout?: boolean;
}) {
  const showFactions = view.isLive && (view.team1 !== null || view.team2 !== null);
  const hasTags =
    view.rconProblem ||
    Boolean(view.seeding) ||
    Boolean(server.crash_loop) ||
    server.runtime === 'external';

  if (!showFactions && !hasTags && !reserveLayout) {
    return null;
  }

  const factionTitle = showFactions ? factionMatchupLabel(view.team1, view.team2) : undefined;

  return (
    <div className="grid min-h-[2.125rem] gap-1 text-2xs text-ink-3" data-testid="server-notes">
      <div
        className="flex h-4 min-h-4 items-center gap-1.5 overflow-hidden"
        data-testid="server-notes-factions"
      >
        {showFactions ? (
          <>
            <FactionFlag faction={view.team1} />
            <span className="min-w-0 truncate font-medium text-ink-2" title={factionTitle}>
              {factionTitle}
            </span>
            <FactionFlag faction={view.team2} />
          </>
        ) : null}
      </div>
      <div
        className="flex h-4 min-h-4 flex-nowrap items-center gap-x-3 overflow-hidden"
        data-testid="server-notes-tags"
      >
        {view.rconProblem ? (
          <span className="shrink-0">
            <StatusDot state={view.rcon.state} label={`RCON: ${view.rcon.label}`} size="sm" />
          </span>
        ) : null}
        {view.seeding ? (
          <span className="shrink-0 whitespace-nowrap font-medium text-warn-ink">
            Сид: {view.seeding.current_players}/{view.seeding.live_at} ({view.seeding.progress_pct}
            %)
          </span>
        ) : null}
        {server.crash_loop ? (
          <span className="shrink-0 whitespace-nowrap font-medium text-crit-ink">цикл сбоев</span>
        ) : null}
        {server.runtime === 'external' ? (
          <span className="shrink-0 whitespace-nowrap">внешний</span>
        ) : null}
      </div>
    </div>
  );
}

function ServerTile({
  server,
  compact = false,
  span = false,
}: {
  server: ServerRow;
  compact?: boolean;
  span?: boolean;
}) {
  const view = glance(server);
  if (compact) {
    return (
      <li className="group min-w-0 overflow-hidden rounded-card border border-line/70 bg-surface/75 opacity-85 transition-colors hover:border-line hover:opacity-100">
        <Link
          href={`/servers/${server.id}`}
          className="flex h-full items-stretch no-underline outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset"
        >
          <span className="sr-only">{`Сервер ${server.display_name}: `}</span>
          <MapArt
            map={server.a2s_status?.map}
            className="relative h-auto w-[4.25rem] shrink-0 self-stretch min-h-[3.5rem]"
          >
            <div className="absolute inset-0 bg-black/35" />
          </MapArt>
          <div className="flex min-w-0 flex-1 items-center justify-between gap-2 px-2 py-2">
            <div className="min-w-0 space-y-0.5">
              <p className="truncate text-xs font-medium text-ink-2 group-hover:text-accent">
                {server.display_name}
              </p>
              <StatusDot state={view.status.state} label={view.status.label} size="sm" />
            </div>
            <span className="shrink-0 text-sm font-semibold tabular-nums text-ink-3">
              <PlayerCount
                isLive={view.isLive}
                players={view.players}
                maxPlayers={view.maxPlayers}
              />
            </span>
          </div>
        </Link>
      </li>
    );
  }
  return (
    <li
      className={`group overflow-hidden rounded-card border border-line bg-surface transition-colors hover:border-line-2${
        span ? ' sm:col-span-2' : ''
      }`}
    >
      <Link
        href={`/servers/${server.id}`}
        className="flex h-full flex-col no-underline outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset"
      >
        <span className="sr-only">{`Сервер ${server.display_name}: `}</span>
        <MapArt map={server.a2s_status?.map} className="h-28 w-full">
          <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/15 to-black/10" />
          <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 p-2.5">
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-white">
                {view.mapName ?? 'Карта не выбрана'}
              </p>
              {view.gamemode ? (
                <p className="text-2xs font-medium uppercase tracking-[0.08em] text-white/70">
                  {view.gamemode}
                </p>
              ) : null}
            </div>
            <span
              className={`inline-flex shrink-0 items-center rounded-sm px-1.5 py-0.5 text-2xs font-semibold text-white backdrop-blur-sm ${
                view.isLive ? 'bg-good/30' : 'bg-black/45'
              }`}
            >
              {view.status.label}
            </span>
          </div>
        </MapArt>
        <div className="flex flex-1 flex-col space-y-2 p-3">
          <div className="flex items-baseline justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-ink group-hover:text-accent">
                {server.display_name}
              </p>
              <p className="truncate font-mono text-2xs text-ink-3">{server.slug}</p>
            </div>
            <p className="shrink-0 text-lg font-semibold tabular-nums text-ink">
              <PlayerCount
                isLive={view.isLive}
                players={view.players}
                maxPlayers={view.maxPlayers}
              />
            </p>
          </div>
          <div className="mt-auto space-y-2">
            <FillBarTrack pct={view.fillPct} />
            <ServerNotes server={server} view={view} reserveLayout />
          </div>
        </div>
      </Link>
    </li>
  );
}

function ServerListRow({ server, compact = false }: { server: ServerRow; compact?: boolean }) {
  const view = glance(server);
  return (
    <li className={compact ? 'opacity-80' : undefined}>
      <Link
        href={`/servers/${server.id}`}
        className={`flex items-center gap-3 no-underline transition-colors hover:bg-raised focus-visible:bg-raised ${
          compact ? 'px-4 py-2' : 'px-4 py-3'
        }`}
      >
        <span className="sr-only">{`Сервер ${server.display_name}: `}</span>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex min-w-0 items-baseline gap-2">
            <span
              className={`truncate font-semibold text-ink ${compact ? 'text-xs text-ink-2' : 'text-sm'}`}
            >
              {server.display_name}
            </span>
            {!compact ? (
              <span className="truncate font-mono text-2xs text-ink-3">{server.slug}</span>
            ) : null}
          </div>
          {!compact ? (
            <>
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-ink-2">
                <span className="truncate">{view.mapName ?? 'Карта не выбрана'}</span>
                {view.gamemode ? (
                  <span className="shrink-0 text-2xs font-medium uppercase tracking-[0.08em] text-ink-3">
                    {view.gamemode}
                  </span>
                ) : null}
                <StatusDot state={view.status.state} label={view.status.label} size="sm" />
              </span>
              {view.fillPct !== null ? (
                <span className="block max-w-48">
                  <FillBar pct={view.fillPct} />
                </span>
              ) : null}
              <ServerNotes server={server} view={view} />
            </>
          ) : (
            <StatusDot state={view.status.state} label={view.status.label} size="sm" />
          )}
        </div>
        <span className="shrink-0 text-right text-sm font-semibold tabular-nums text-ink">
          <PlayerCount isLive={view.isLive} players={view.players} maxPlayers={view.maxPlayers} />
        </span>
      </Link>
    </li>
  );
}
