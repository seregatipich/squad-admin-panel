'use client';
import Link from 'next/link';
import { memo, useState } from 'react';
import { FactionFlag } from '@/components/FactionFlag';
import { layerGamemode, MapArt, mapBaseName } from '@/components/MapArt';
import {
  AlertDialog,
  Button,
  ButtonLink,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  InlineBanner,
  PlusIcon,
  RingGauge,
  ringTone,
  Skeleton,
  StatusDot,
  type StatusState,
  UsersIcon,
} from '@/components/ui';
import { apiResult } from '@/lib/api';
import { describeLoadError } from '@/lib/load-error';
import { RelativeTime } from './RelativeTime';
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

/**
 * Серверы плиткой: вместо таблицы у каждого сервера крупная карточка с
 * пейзажем карты, противостоянием фракций и шкалой игроков — то, ради чего
 * раньше приходилось открывать страницу сервера. Плитки сортируются как
 * ответ API (по имени).
 */
export const ServerCards = memo(function ServerCards({
  servers,
  loading,
  error,
  canRestart,
  onRefresh,
}: {
  servers: ServerRow[];
  loading: boolean;
  error: string | null;
  /** Whether the viewer holds `server:restart`; the restart button is hidden otherwise. */
  canRestart: boolean;
  onRefresh: () => void;
}) {
  return (
    <Card as="section" padding="none">
      <CardHeader
        title="Серверы"
        count={servers.length === 0 ? undefined : servers.length}
        actions={
          <>
            <ButtonLink href="/servers/new" size="sm">
              <PlusIcon />
              Создать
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
        <CardBody className="grid gap-4 sm:grid-cols-2">
          {[0, 1].map((i) => (
            <div key={i} className="rounded-card border border-line bg-raised">
              <Skeleton variant="card" className="rounded-b-none" />
              <div className="space-y-2 p-3">
                <Skeleton variant="text" width="66%" />
                <Skeleton
                  variant="text"
                  width="33%"
                  label={i === 0 ? 'Загружаем список серверов' : undefined}
                />
              </div>
            </div>
          ))}
        </CardBody>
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
      ) : (
        <ul className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2" aria-label="Серверы">
          {servers.map((s) => (
            <ServerCard key={s.id} server={s} canRestart={canRestart} onAction={onRefresh} />
          ))}
        </ul>
      )}
    </Card>
  );
});

function ServerCard({
  server,
  canRestart,
  onAction,
}: {
  server: ServerRow;
  canRestart: boolean;
  onAction: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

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

  const mapName = isLive ? mapBaseName(server.a2s_status?.map) : null;
  const gamemode = isLive ? layerGamemode(server.a2s_status?.map) : null;
  const players = server.a2s_status?.players ?? server.player_count;
  const maxPlayers = server.a2s_status?.max_players;
  const fillPct =
    isLive && players != null && maxPlayers ? Math.min(100, (players / maxPlayers) * 100) : null;
  const factions = server.team_factions ?? [];
  const team1 = factions.find((f) => f.team_id === 1)?.faction ?? null;
  const team2 = factions.find((f) => f.team_id === 2)?.faction ?? null;
  const seeding = server.seeding?.state === 'seeding' ? server.seeding : null;

  async function restart() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await apiResult<unknown>(`/api/v1/servers/${server.id}/restart`, {
        method: 'POST',
        discardBody: true,
      });
      if (!result.ok) {
        setError(
          result.error.status === 403
            ? 'Нет прав на перезапуск сервера'
            : describeLoadError(result.error),
        );
      } else {
        onAction();
      }
    } catch (e) {
      setError(describeLoadError(e));
    } finally {
      setBusy(false);
      setConfirmOpen(false);
    }
  }

  return (
    <li className="overflow-hidden rounded-card border border-line bg-surface transition-colors hover:border-line-2">
      <Link href={`/servers/${server.id}`} className="block no-underline">
        {/* Видимые подписи (карта, статус) остаются частью имени ссылки (WCAG 2.5.3):
            aria-label заменил бы их, поэтому имя сервера добавлено скрытым текстом. */}
        <span className="sr-only">{`Сервер ${server.display_name}: `}</span>
        <MapArt map={server.a2s_status?.map} className="h-28 w-full">
          {/* Градиент для читаемости подписей поверх пейзажа. */}
          <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/20 to-transparent" />
          <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 p-2.5">
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-white">
                {mapName ?? 'Карта не выбрана'}
              </p>
              {gamemode ? (
                <p className="text-2xs font-medium uppercase tracking-[0.08em] text-white/70">
                  {gamemode}
                </p>
              ) : null}
            </div>
            <span
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-sm px-1.5 py-0.5 text-2xs font-semibold backdrop-blur-sm ${
                isLive ? 'bg-good/25 text-white' : 'bg-black/40 text-white/80'
              }`}
            >
              {status.label}
            </span>
          </div>
        </MapArt>
      </Link>

      <div className="space-y-3 p-3.5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <Link
              href={`/servers/${server.id}`}
              className="block truncate text-[15px] font-semibold text-ink no-underline hover:text-accent"
            >
              {server.display_name}
            </Link>
            <p className="truncate text-2xs text-ink-3">
              {server.slug}
              {server.last_poll_at ? (
                <>
                  {' · опрос '}
                  <RelativeTime ts={server.last_poll_at} />
                </>
              ) : null}
            </p>
          </div>
          <span className="inline-flex shrink-0 items-center gap-1 text-sm font-semibold tabular-nums text-ink">
            <UsersIcon className="size-4 text-ink-3" />
            {isLive ? `${players ?? '—'}${maxPlayers ? `/${maxPlayers}` : ''}` : '—'}
          </span>
        </div>

        {/* Противостояние фракций: флаг + название с каждой стороны. */}
        {isLive && (team1 || team2) ? (
          <div className="flex items-center justify-between gap-2 rounded-ctl border border-line bg-raised px-2.5 py-1.5">
            <span className="flex min-w-0 items-center gap-1.5">
              <FactionFlag faction={team1} />
              <span className="truncate text-xs font-medium text-ink-2" title={team1 ?? undefined}>
                {team1 ?? '—'}
              </span>
            </span>
            <span className="shrink-0 font-mono text-2xs font-semibold text-ink-4">VS</span>
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-xs font-medium text-ink-2" title={team2 ?? undefined}>
                {team2 ?? '—'}
              </span>
              <FactionFlag faction={team2} />
            </span>
          </div>
        ) : null}

        {fillPct !== null ? (
          <div className="flex items-center gap-3">
            <RingGauge
              pct={fillPct}
              tone={ringTone(fillPct)}
              size={52}
              label={`Заполнено ${players} из ${maxPlayers} слотов`}
            >
              {Math.round(fillPct)}%
            </RingGauge>
            <div className="text-2xs leading-relaxed text-ink-3">
              <p>
                Слоты: <span className="font-semibold text-ink-2">{players}</span> из {maxPlayers}
              </p>
              <p>
                Свободно:{' '}
                <span className="font-semibold text-ink-2">
                  {Math.max(0, (maxPlayers ?? 0) - (players ?? 0))}
                </span>
              </p>
            </div>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-ink-3">
          <StatusDot state={rcon.state} label={`RCON: ${rcon.label}`} size="sm" />
          {seeding ? (
            <span className="font-medium text-warn-ink">
              Сид: {seeding.current_players}/{seeding.live_at} ({seeding.progress_pct}%)
            </span>
          ) : null}
          {server.crash_loop ? <span className="font-medium text-crit-ink">цикл сбоев</span> : null}
          {server.runtime === 'external' ? <span>внешний</span> : null}
        </div>

        <div className="flex items-center justify-end gap-2">
          {error ? (
            <span role="alert" className="mr-auto text-2xs text-crit">
              {error}
            </span>
          ) : null}
          <ButtonLink href={`/servers/${server.id}`} size="sm">
            Открыть
          </ButtonLink>
          {canRestart ? (
            <Button
              size="sm"
              loading={busy}
              onClick={() => setConfirmOpen(true)}
              disabled={!isLive}
              title={
                !isLive ? 'Доступно только для работающих серверов' : 'Перезапустить контейнер'
              }
            >
              Перезапуск
            </Button>
          ) : null}
        </div>
      </div>

      <AlertDialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title="Перезапустить сервер"
        body={`«${server.display_name}» перезапустится, все игроки будут отключены. Сохранённые данные не пострадают.`}
        confirmLabel="Перезапустить"
        cancelLabel="Отмена"
        tone="default"
        busy={busy}
        onConfirm={restart}
      />
    </li>
  );
}
