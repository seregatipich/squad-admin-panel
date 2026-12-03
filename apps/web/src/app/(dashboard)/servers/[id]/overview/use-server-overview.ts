'use client';

import { useMemo } from 'react';
import type { StatusState } from '@/components/ui';
import { getServerState } from '@/lib/data/servers';
import { canBanNick, hasPermission, useMe } from '@/lib/me-context';
import { type ServerLive, type ServerPorts, toServerLive } from '@/lib/server-model';
import { useApiResource, usePolledResource } from '@/lib/use-polled-resource';
import { currentMapName } from '../a2s-view';

/** From here the overview is the desktop console; below it, the phone tabs. */
export const OVERVIEW_DESKTOP_QUERY = '(min-width: 1024px)';

const POLL_INTERVAL_MS = 5000;
const STATE_POLL_INTERVAL_MS = 5000;
const NO_PERMISSIONS: readonly string[] = [];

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

/** `GET /servers/{id}` of garnison-backend: `Server` + `ports` + `maintenance` (aliases added). */
export interface ServerRow {
  id: string;
  display_name: string;
  status: string;
  observed_state: string;
  desired_state: string;
  slot: number | null;
  build_id: string | null;
  memory_max_mb: number | null;
  ports: ServerPorts | null;
  /** Active maintenance plan (`pending | sent | ready`), else `null`. */
  maintenance: { state: string; mode: string; force_at: string; reasons: string[] } | null;
}

/**
 * What the overview still reads of the old RCON status: the connection to the bridge as a state
 * word and the player count, both taken from `GET /servers/{id}/state`.
 */
export interface RconStatus {
  state: 'connected' | 'disconnected' | 'connecting' | 'paused' | 'not_polled';
  player_count?: number;
}

/** Bridge connection from the live snapshot: fresh = connected, lagging = disconnected. */
export function connectionOf(live: ServerLive | null): RconStatus {
  if (!live) return { state: 'not_polled' };
  return { state: live.stale ? 'disconnected' : 'connected', player_count: live.players };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reads `GET /servers/{id}`; `null` for a body without id and name. */
export function toDetailRow(raw: unknown): ServerRow | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.name !== 'string') return null;
  const observed = typeof raw.observed_state === 'string' ? raw.observed_state : 'unknown';
  const plan = isRecord(raw.maintenance) ? raw.maintenance : null;
  return {
    id: raw.id,
    display_name: raw.name,
    status: typeof raw.status === 'string' ? raw.status : observed,
    observed_state: observed,
    desired_state: typeof raw.desired_state === 'string' ? raw.desired_state : 'stopped',
    slot: typeof raw.slot === 'number' ? raw.slot : null,
    build_id: typeof raw.build_id === 'string' ? raw.build_id : null,
    memory_max_mb: typeof raw.memory_max_mb === 'number' ? raw.memory_max_mb : null,
    ports: isRecord(raw.ports) ? (raw.ports as unknown as ServerPorts) : null,
    maintenance: plan
      ? {
          state: String(plan.state ?? ''),
          mode: String(plan.mode ?? ''),
          force_at: String(plan.force_at ?? ''),
          reasons: Array.isArray(plan.reasons) ? plan.reasons.map(String) : [],
        }
      : null,
  };
}

export interface ServerOverviewReady {
  id: string;
  server: ServerRow;
  /** Only `max_players` is known (from the live snapshot). */
  settings: { max_players: number } | null;
  rconStatus: RconStatus;
  live: ServerLive | null;
  crashLoop: boolean;
  err: string | null;
  refresh: (options?: { skipIfInFlight?: boolean }) => Promise<void>;
  canChat: boolean;
  canSquadActions: boolean;
  canChangeMap: boolean;
  canBan: boolean;
  canViewChat: boolean;
  canDownloadLogs: boolean;
  canSyncAdminsCfg: boolean;
  canViewCombat: boolean;
  modPermissions: readonly string[];
  /** `players.id` of the operator, `null` for a service account or before `/me` answers. */
  selfPlayerId: string | null;
  panelPermissions: readonly string[];
  statusView: { state: StatusState; label: string };
  currentMap: string | null;
  external: boolean;
  logsEnabled: boolean;
  containerLogsExist: boolean;
}

export type ServerOverview =
  | { phase: 'loading' }
  | { phase: 'error'; message: string; refresh: () => Promise<void> }
  | ({ phase: 'ready' } & ServerOverviewReady);

/**
 * Данные операционного экрана: карточка сервера, права и живые статусы.
 * Оба дерева (ПК и телефон) читают один и тот же результат, поэтому опрос и
 * подписки шины существуют в одном экземпляре.
 */
export function useServerOverview(id: string): ServerOverview {
  const {
    data = null,
    errorMessage: err,
    refresh,
  } = useApiResource<unknown>(`/api/v1/servers/${id}`, {
    intervalMs: POLL_INTERVAL_MS,
    pauseWhenHidden: true,
  });
  const stateResource = usePolledResource(
    `server-state:${id}`,
    (signal) => getServerState(id, { signal }),
    { intervalMs: STATE_POLL_INTERVAL_MS, pauseWhenHidden: true },
  );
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
  const canBan = canBanNick(me);
  const canViewChat = hasPermission(me, 'events:view');
  const canDownloadLogs = hasPermission(me, 'server:download_logs');
  const canSyncAdminsCfg = hasPermission(me, 'admin_group:edit');
  const modPermissions = useMemo(
    () => panelPermissions.filter((key) => key.startsWith('mod:')),
    [panelPermissions],
  );
  if (err && !data) return { phase: 'error', message: err, refresh };
  if (!data) return { phase: 'loading' };

  const server = toDetailRow(data);
  if (!server) return { phase: 'error', message: 'Некорректный ответ сервера', refresh };
  const containerLogsExist =
    server.status === 'running' || server.status === 'starting' || server.status === 'stopping';
  const live = stateResource.data ? toServerLive(stateResource.data) : null;
  const running = server.status === 'running';

  return {
    phase: 'ready',
    id,
    server,
    settings: live ? { max_players: live.max_players } : null,
    rconStatus: running ? connectionOf(live) : { state: 'not_polled' },
    live,
    crashLoop: server.observed_state === 'crashed',
    err,
    refresh,
    canChat,
    canSquadActions,
    canChangeMap,
    canBan,
    canViewChat,
    canDownloadLogs,
    canSyncAdminsCfg,
    canViewCombat: me?.combat_view === true,
    modPermissions,
    selfPlayerId: me?.player_id && /^\d+$/.test(me.player_id) ? me.player_id : null,
    panelPermissions,
    statusView: STATUS_VIEW[server.status] ?? { state: 'idle', label: server.status },
    currentMap: live?.layer ? currentMapName(live.layer, null) : null,
    external: false,
    // `GET /servers/{id}/log` tails the server's log while the server process exists.
    logsEnabled: containerLogsExist && canDownloadLogs,
    containerLogsExist,
  };
}
