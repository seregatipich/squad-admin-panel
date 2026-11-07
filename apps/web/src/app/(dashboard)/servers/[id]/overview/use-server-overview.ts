'use client';

import type { LogSourceSummary } from '@squad/shared-types';
import { useCallback, useMemo, useState } from 'react';
import type { StatusState } from '@/components/ui';
import { apiSend, describeHttpError } from '@/lib/api';
import { canBanNick, hasPermission, useMe } from '@/lib/me-context';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { useApiResource } from '@/lib/use-polled-resource';
import { type A2sStatus, currentMapName } from '../a2s-view';

/** From here the overview is the desktop console; below it, the phone tabs. */
export const OVERVIEW_DESKTOP_QUERY = '(min-width: 1024px)';

const POLL_INTERVAL_MS = 3000;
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

export interface ServerRow {
  id: string;
  display_name: string;
  slug: string;
  status: string;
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

export interface RconStatus {
  state: 'connected' | 'disconnected' | 'connecting' | 'paused' | 'not_polled';
  ts?: string;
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

interface ServerResponse {
  server: ServerRow;
  settings: ServerSettings | null;
  rcon_status: RconStatus;
  container: unknown;
  host: unknown;
  log_source?: LogSourceSummary | null;
  connection?: { rcon_host: string | null; rcon_port: number | null } | null;
  a2s_status?: A2sStatus | null;
  crash_loop?: boolean;
  crash_count?: number;
}

export interface ServerOverviewReady {
  id: string;
  server: ServerRow;
  settings: ServerSettings | null;
  rconStatus: RconStatus;
  a2sStatus: A2sStatus | null;
  crashLoop: boolean;
  err: string | null;
  refresh: (options?: { skipIfInFlight?: boolean }) => Promise<void>;
  resumeError: string | null;
  resumeRcon: () => Promise<void>;
  canChat: boolean;
  canSquadActions: boolean;
  canChangeMap: boolean;
  canBan: boolean;
  canViewChat: boolean;
  canDownloadLogs: boolean;
  canSyncAdminsCfg: boolean;
  canResumeRcon: boolean;
  canViewCombat: boolean;
  modPermissions: readonly string[];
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
  const canBan = canBanNick(me);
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
  const onLiveRcon = useCallback(
    (event: { data: { server_id: string } }) => {
      if (event.data.server_id === id) void refresh({ skipIfInFlight: true });
    },
    [id, refresh],
  );
  useLiveSubscription('rcon.status', onLiveRcon);

  if (err && !data) return { phase: 'error', message: err, refresh };
  if (!data) return { phase: 'loading' };

  const { server, settings, rcon_status } = data;
  const external = server.runtime === 'external';
  const containerLogsExist =
    !external &&
    (server.status === 'running' || server.status === 'starting' || server.status === 'stopping');

  return {
    phase: 'ready',
    id,
    server,
    settings,
    rconStatus: rcon_status,
    a2sStatus: data.a2s_status ?? null,
    crashLoop: data.crash_loop === true,
    err,
    refresh,
    resumeError,
    resumeRcon,
    canChat,
    canSquadActions,
    canChangeMap,
    canBan,
    canViewChat,
    canDownloadLogs,
    canSyncAdminsCfg,
    canResumeRcon,
    canViewCombat: me?.combat_view === true,
    modPermissions,
    panelPermissions,
    statusView: STATUS_VIEW[server.status] ?? { state: 'idle', label: server.status },
    currentMap: currentMapName(rcon_status.current_map, data.a2s_status),
    external,
    logsEnabled: containerLogsExist && canDownloadLogs,
    containerLogsExist,
  };
}
