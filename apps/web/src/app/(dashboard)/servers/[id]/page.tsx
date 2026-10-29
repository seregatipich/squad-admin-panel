'use client';
import type { LogSourceSummary } from '@squad/shared-types';
import { use, useCallback, useMemo, useState } from 'react';
import { AdminsCfgDriftBanner } from '@/components/AdminsCfgDriftBanner';
import { BroadcastComposer } from '@/components/BroadcastComposer';
import { LogSourceBadge } from '@/components/LogSourceNotice';
import {
  Button,
  Card,
  formatClock,
  GroupedList,
  GroupedRow,
  InlineBanner,
  PageContainer,
  Skeleton,
  SkeletonTable,
  StatusDot,
  type StatusState,
  WidgetSection,
} from '@/components/ui';
import { apiSend, describeHttpError } from '@/lib/api';
import { hasPermission, useMe } from '@/lib/me-context';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { useApiResource } from '@/lib/use-polled-resource';
import { type A2sStatus, a2sView, currentMapName } from './a2s-view';
import { ChatPanel } from './ChatPanel';
import { ContainerLogPanel } from './ContainerLogPanel';
import { LivePlayers } from './live-players';
import { MapWidget } from './map-widget';

interface ServerRow {
  id: string;
  display_name: string;
  slug: string;
  status: string;
  /** `external` — размещён вне панели: нет контейнера и конфигов, только RCON/A2S; боевые логи идут из SquadGame.log через источник логов (`log_source`). */
  runtime?: string;
  created_at: string;
  updated_at: string;
}

interface ServerSettings {
  server_id: string;
  game_port: number;
  query_port: number;
  beacon_port: number;
  rcon_port: number;
  max_players: number;
  tickrate: number;
  multihome: string;
  install_path: string;
  seed_live_at?: number;
  seed_hysteresis?: number;
}

interface RconStatus {
  state: 'connected' | 'disconnected' | 'connecting' | 'paused' | 'not_polled';
  ts?: string;
  /** `paused`: ISO deadline of the operator pause, the operator's name and the reason they gave. */
  until?: string;
  by_name?: string | null;
  reason?: string | null;
  player_count?: number;
  last_poll_at?: string;
  backoffMs?: number;
  tickrate_rt?: number;
  current_map?: string;
  licensed_server?: boolean;
  password_protected?: boolean;
}

interface ContainerRuntime {
  state: string;
  running: boolean;
  started_at: string | null;
  finished_at: string | null;
  image: string | null;
  pid: number | null;
  restart_count: number;
  exit_code: number;
  cpu_percent?: number;
  mem_used_bytes?: number;
  mem_limit_bytes?: number;
}

interface HostInfo {
  address: string;
  hostname: string;
}

interface ServerResponse {
  server: ServerRow;
  settings: ServerSettings | null;
  rcon_status: RconStatus;
  container: ContainerRuntime | null;
  host: HostInfo | null;
  /** Состояние источника SquadGame.log; `null` у серверов, размещённых панелью. */
  log_source?: LogSourceSummary | null;
  connection?: { rcon_host: string | null; rcon_port: number | null } | null;
  a2s_status?: A2sStatus | null;
  crash_loop?: boolean;
  crash_count?: number;
}

const POLL_INTERVAL_MS = 3000;

/** Stable stand-in for the permissions before `/me` answers, so memoized children keep their props. */
const NO_PERMISSIONS: readonly string[] = [];

/**
 * Состояние контейнера словами и тоном. Английские `running`/`stopped` не остаются в русском
 * интерфейсе; незнакомое значение показывается как есть (§5).
 */
const STATUS_VIEW: Record<string, { state: StatusState; label: string }> = {
  running: { state: 'good', label: 'работает' },
  starting: { state: 'warn', label: 'запускается' },
  stopping: { state: 'warn', label: 'останавливается' },
  installing: { state: 'warn', label: 'устанавливается' },
  ready: { state: 'idle', label: 'готов к запуску' },
  stopped: { state: 'idle', label: 'остановлен' },
  pending: { state: 'idle', label: 'ожидает' },
  failed: { state: 'crit', label: 'сбой' },
};

function rconView(status: RconStatus): { state: StatusState; label: string } {
  if (status.state === 'connected') return { state: 'good', label: 'подключён' };
  if (status.state === 'connecting') {
    const backoff = status.backoffMs ? ` (пауза ${Math.round(status.backoffMs / 1000)} с)` : '';
    return { state: 'warn', label: `переподключение${backoff}` };
  }
  if (status.state === 'paused') {
    const until = status.until ? formatClock(status.until) : null;
    return { state: 'warn', label: `приостановлен оператором${until ? ` до ${until}` : ''}` };
  }
  if (status.state === 'not_polled') return { state: 'idle', label: 'сервер не запущен' };
  return { state: 'crit', label: 'нет связи' };
}

/**
 * Операционный экран сервера: то, на что оператор смотрит во время матча. Блоки идут по
 * частоте обращения: ростер и карта, затем чат, и только внизу — служебное (адрес, порты,
 * журналы). Кнопки жизненного цикла живут в «Настройках» — `settings/ServerControls.tsx`.
 *
 * `<h1>` с именем сервера принадлежит `layout.tsx`; здесь только заголовки разделов.
 */
export default function ServerDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  // Each GET /servers/:id costs several DB/Redis reads and two privileged bridge RPCs, so a slow
  // response must not pile up behind the next poll tick or a live nudge: the hook skips a tick
  // while a request is in flight and the nudge below passes `skipIfInFlight`. server.status and
  // rcon.status already push every change live, so the poll is a backstop and pauses while the
  // tab is hidden.
  const {
    data = null,
    errorMessage: err,
    refresh,
    setData,
  } = useApiResource<ServerResponse>(`/api/v1/servers/${id}`, {
    intervalMs: POLL_INTERVAL_MS,
    pauseWhenHidden: true,
  });
  const { me } = useMe();
  const panelPermissions = me?.permissions ?? NO_PERMISSIONS;
  const canChat =
    (me?.squad_permissions?.includes('chat') ?? false) && hasPermission(me, 'server:message');
  const canSquadActions =
    (me?.squad_permissions?.includes('forceteamchange') ?? false) &&
    hasPermission(me, 'server:squad_actions');
  const canChangeMap =
    (me?.squad_permissions?.includes('changemap') ?? false) &&
    hasPermission(me, 'server:change_map');
  const canBan =
    (me?.squad_permissions?.includes('ban') ?? false) && hasPermission(me, 'mod:ban_perm');
  // Лента чата читается через `GET /api/v1/chat/messages` и WS, обе требуют `events:view`.
  const canViewChat = hasPermission(me, 'events:view');
  const canDownloadLogs = hasPermission(me, 'server:download_logs');
  const canSyncAdminsCfg = hasPermission(me, 'admin_group:edit');
  const canResumeRcon = hasPermission(me, 'server:rcon_pause');
  const [resumeError, setResumeError] = useState<string | null>(null);
  const resumeRcon = useCallback(async () => {
    setResumeError(null);
    try {
      await apiSend(`/api/v1/servers/${id}/rcon-pause`, { method: 'DELETE' });
      await refresh();
    } catch (error) {
      setResumeError(describeHttpError(error));
    }
  }, [id, refresh]);
  const modPermissions = useMemo(
    () => panelPermissions.filter((key) => key.startsWith('mod:')),
    [panelPermissions],
  );
  const onLiveStatus = useCallback(
    (event: { data: { server_id: string; status: string } }) => {
      if (event.data.server_id !== id) return;
      setData((prev) =>
        prev ? { ...prev, server: { ...prev.server, status: event.data.status } } : prev,
      );
    },
    [id, setData],
  );
  useLiveSubscription('server.status', onLiveStatus);

  // worker-rcon публикует `rcon.status`, только когда меняется то, что здесь
  // видно (игроки, карта, следующий слой, очередь), — перечитываем карточку
  // сразу, не дожидаясь очередного тика опроса.
  const onLiveRcon = useCallback(
    (event: { data: { server_id: string } }) => {
      if (event.data.server_id === id) void refresh({ skipIfInFlight: true });
    },
    [id, refresh],
  );
  useLiveSubscription('rcon.status', onLiveRcon);

  const currentStatus = data?.server.status ?? null;
  const isExternal = data?.server.runtime === 'external';
  const containerLogsExist =
    !isExternal &&
    (currentStatus === 'running' || currentStatus === 'starting' || currentStatus === 'stopping');
  // В потоке те же строки, что в SquadGame.log, вместе с IP игроков, поэтому API пускает к нему
  // только с server:download_logs.
  const logsEnabled = containerLogsExist && canDownloadLogs;

  if (err && !data) {
    return (
      <PageContainer>
        <InlineBanner
          tone="crit"
          title="Не удалось загрузить сервер"
          description={err}
          action={
            <Button size="sm" onClick={() => void refresh()}>
              Повторить
            </Button>
          }
        />
      </PageContainer>
    );
  }
  if (!data) {
    return (
      <PageContainer>
        <Skeleton variant="block" label="Загружается состояние сервера" />
        <SkeletonTable rows={6} cols={6} />
      </PageContainer>
    );
  }

  const { server, settings, rcon_status, host } = data;
  const external = server.runtime === 'external';
  const statusView = STATUS_VIEW[server.status] ?? {
    state: 'idle' as StatusState,
    label: server.status,
  };
  const rcon = rconView(rcon_status);
  const a2s = a2sView(data.a2s_status, rcon_status);
  const currentMap = currentMapName(rcon_status.current_map, data.a2s_status);

  return (
    <PageContainer>
      {err ? (
        <InlineBanner
          tone="crit"
          title="Данные на экране могли устареть"
          description={err}
          action={
            <Button size="sm" onClick={() => void refresh()}>
              Повторить
            </Button>
          }
        />
      ) : null}

      <AdminsCfgDriftBanner serverId={server.id} canSync={canSyncAdminsCfg} />

      {rcon_status.state === 'paused' ? (
        <InlineBanner
          tone="warn"
          title={`RCON приостановлен${rcon_status.until ? ` до ${formatClock(rcon_status.until) ?? '—'}` : ''}${rcon_status.by_name ? ` (${rcon_status.by_name})` : ''}`}
          description={
            resumeError ??
            'Панель не подключается к серверу: чат не архивируется, список игроков пуст, команды из панели не отправляются.'
          }
          action={
            canResumeRcon ? (
              <Button size="sm" onClick={() => void resumeRcon()}>
                Возобновить
              </Button>
            ) : undefined
          }
        />
      ) : null}

      {data.crash_loop ? (
        <InlineBanner
          tone="crit"
          title="Сервер в цикле аварий — автоперезапуск отключён"
          description="Проверьте журнал контейнера и запустите сервер вручную в «Настройках»."
        />
      ) : null}

      {/* Герой раздела: имя сервера крупно, статус, карта и адрес — всё, что
          нужно распознать с первого взгляда при входе, до деталей ниже. */}
      <Card padding="none" as="section" className="overflow-hidden">
        <div className="border-b-2 border-accent/60 bg-gradient-to-r from-accent-dim via-raised to-surface px-5 py-4">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="flex min-w-0 items-center gap-3">
              <StatusDot state={statusView.state} label={statusView.label} />
              <h2 className="truncate text-xl font-medium text-ink">{server.display_name}</h2>
              <span className="shrink-0 rounded-sm border border-line bg-bg px-1.5 py-px text-xs text-ink-2">
                {statusView.label}
              </span>
              <LogSourceBadge logSource={data.log_source} />
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-ink-2">
              {currentMap ? <span className="truncate font-mono">{currentMap}</span> : null}
              {typeof rcon_status.player_count === 'number' ? (
                <span className="tabular-nums">
                  {rcon_status.player_count}
                  {settings ? `/${settings.max_players}` : ''} игроков
                </span>
              ) : null}
              {host ? (
                <span className="font-mono text-ink-3">
                  {host.address}
                  {settings ? `:${settings.game_port}` : ''}
                </span>
              ) : null}
            </div>
          </div>
        </div>
      </Card>

      {/* 1. Ростер — то, ради чего экран открывают во время матча: кто сейчас
          в игре, в каком отряде и что с ним можно сделать. Он стоит выше
          карты, потому что читают его постоянно, а адрес и порты — один раз
          при настройке. Выше него остаются
          только баннеры аварий: предупреждение, уехавшее под список из ста
          строк, никого не предупреждает. */}
      <LivePlayers
        serverId={server.id}
        serverName={server.display_name}
        canChat={canChat}
        canSquadActions={canSquadActions}
        modPermissions={modPermissions}
        panelPermissions={panelPermissions}
        canViewCombat={me?.combat_view === true}
      />

      {/* 2. Карта — управление матчем, который сейчас идёт. */}
      <WidgetSection panelId={`server-${server.id}-map`} title="Карта и матч">
        <MapWidget serverId={server.id} canChangeMap={canChangeMap} />
      </WidgetSection>

      {/* 3. Чат и объявления — то, что оператор отправляет в игру. */}
      {canViewChat ? (
        <WidgetSection panelId={`server-${server.id}-chat`} title="Чат">
          <ChatPanel serverId={id} canBan={canBan} />
        </WidgetSection>
      ) : null}

      <BroadcastComposer serverId={server.id} serverName={server.display_name} canChat={canChat} />

      {/* 4. Служебное: адрес и порты читают один раз при настройке. */}
      <GroupedList
        title="Подключение"
        footnote={
          external
            ? 'Адрес, порты и пароль RCON внешнего сервера меняются в его настройках.'
            : 'Адрес и порты задаются при установке сервера и меняются в его настройках.'
        }
      >
        {settings ? (
          <>
            <GroupedRow
              label="Адрес"
              control={<span className="font-mono">{host?.address ?? '—'}</span>}
            />
            <GroupedRow
              label="Игровой порт"
              description="UDP"
              control={<span className="font-mono">{settings.game_port}</span>}
            />
            <GroupedRow
              label="Порт запросов"
              description={a2s?.detail ? `UDP · ${a2s.detail}` : 'UDP'}
              control={
                <>
                  <span className="font-mono">{settings.query_port}</span>
                  {a2s && <StatusDot state={a2s.state} label={a2s.label} size="sm" />}
                </>
              }
            />
            {external ? null : (
              <GroupedRow
                label="Порт маяка"
                description="UDP"
                control={<span className="font-mono">{settings.beacon_port}</span>}
              />
            )}
            <GroupedRow
              label="Порт RCON"
              description="TCP"
              control={
                <>
                  <span className="font-mono">{settings.rcon_port}</span>
                  <StatusDot state={rcon.state} label={rcon.label} size="sm" />
                </>
              }
            />
          </>
        ) : (
          <GroupedRow label="Настройки не заданы" description="Сервер ещё не установлен" />
        )}
      </GroupedList>

      {external ? null : (
        <WidgetSection panelId={`server-${server.id}-logs`} title="Логи контейнера">
          <ContainerLogPanel
            serverId={id}
            logsEnabled={logsEnabled}
            containerLogsExist={containerLogsExist}
            canDownloadLogs={canDownloadLogs}
            serverStatus={server.status}
            statusLabel={statusView.label}
          />
        </WidgetSection>
      )}
    </PageContainer>
  );
}
