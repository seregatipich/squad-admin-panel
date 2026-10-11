import { useCallback, useEffect, useMemo, useRef } from 'react';
import { ApiError, apiFetch } from '@/lib/api';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { usePolledResource } from '@/lib/use-polled-resource';
import type {
  AuditRow,
  BridgeStatus,
  HostInfo,
  HostMetrics,
  ReadyCheck,
  ServerRow,
  Worker,
} from './types';

/** Bridge status and host metrics: what an operator watches live. */
const HOT_POLL_MS = 4000;
/**
 * The server list is pushed by `server.status` / `rcon.status`; the poll is
 * only the backstop for what those events do not carry (A2S, factions).
 */
const SERVERS_POLL_MS = 15_000;
/** Audit feed and health checks change slowly and cost several DB/Redis reads. */
const SLOW_POLL_MS = 20_000;
/** Live-bus nudges refetch the server list at most this often. */
const LIVE_REFRESH_MIN_INTERVAL_MS = 3000;

const NO_SERVERS: ServerRow[] = [];
const NO_AUDIT_ROWS: AuditRow[] = [];
const NO_WORKERS: Worker[] = [];

/** Reads a JSON endpoint; a failed answer reads `<path> <status>` in the error strips. */
async function fetchJson<T>(path: string, signal: AbortSignal): Promise<T> {
  try {
    return await apiFetch<T>(path, { signal });
  } catch (e) {
    if (e instanceof ApiError) throw new Error(`${path} ${e.status}`);
    throw e;
  }
}

/**
 * Everything the dashboard shows, each source on its own cadence and with its
 * own error: a slow audit query or a failing health endpoint no longer holds
 * back (or re-renders) the server tiles. A failed source never keeps stale
 * numbers on screen (DASH-545) — except the audit feed, whose last rows stay
 * next to an error strip.
 *
 * Polls pause while the tab is hidden and resume when it returns
 * (`usePolledResource`); a poll tick never overlaps a request in flight
 * (DASH-546).
 */
export function useDashboardData() {
  const bridgeResource = usePolledResource<BridgeStatus>(
    'dashboard:bridge',
    (signal) => fetchJson('/api/v1/host/bridge-status', signal),
    { intervalMs: HOT_POLL_MS },
  );
  const metricsResource = usePolledResource<HostMetrics>(
    'dashboard:metrics',
    (signal) => fetchJson('/api/v1/host/metrics', signal),
    { intervalMs: HOT_POLL_MS },
  );
  const serversResource = usePolledResource<{ items: ServerRow[] }>(
    'dashboard:servers',
    (signal) => fetchJson('/api/v1/servers', signal),
    { intervalMs: SERVERS_POLL_MS },
  );
  const auditResource = usePolledResource<{ items: AuditRow[] }>(
    'dashboard:audit',
    (signal) => fetchJson('/api/v1/audit?page_size=25', signal),
    { intervalMs: SLOW_POLL_MS },
  );
  const readyResource = usePolledResource<ReadyCheck>(
    'dashboard:ready',
    (signal) => fetchJson('/api/v1/health/dependencies', signal),
    { intervalMs: SLOW_POLL_MS },
  );
  const workersResource = usePolledResource<{ items: Worker[] }>(
    'dashboard:workers',
    (signal) => fetchJson('/api/v1/health/workers', signal),
    { intervalMs: SLOW_POLL_MS },
  );
  // `host/info` forks `docker --version` on the bridge and rereads
  // `/etc/os-release`/`/proc` on every call (apps/bridge/internal/metrics/host.go),
  // while its data (OS, kernel, CPU, IP) is effectively static: read once
  // (DASH-546 / DASH-1334).
  const infoResource = usePolledResource<HostInfo>('dashboard:info', (signal) =>
    fetchJson('/api/v1/host/info', signal),
  );

  const { setData: setServersData, refresh: refreshServers } = serversResource;
  const lastLiveRefreshAt = useRef(0);
  const trailingRefresh = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (trailingRefresh.current !== null) clearTimeout(trailingRefresh.current);
    },
    [],
  );

  const onServerStatus = useCallback(
    (event: { data: { server_id: string; status: string } }) => {
      setServersData((previous) =>
        previous
          ? {
              ...previous,
              items: previous.items.map((server) =>
                server.id === event.data.server_id
                  ? { ...server, status: event.data.status }
                  : server,
              ),
            }
          : previous,
      );
    },
    [setServersData],
  );
  useLiveSubscription('server.status', onServerStatus);

  // `rcon.status` fires on every player or map change of any server. Refetch
  // right away, at most once per interval, and once more at the end of the
  // interval so the last event of a burst is not lost.
  const onRconStatus = useCallback(() => {
    const sinceLast = Date.now() - lastLiveRefreshAt.current;
    if (sinceLast >= LIVE_REFRESH_MIN_INTERVAL_MS) {
      lastLiveRefreshAt.current = Date.now();
      void refreshServers({ skipIfInFlight: true });
      return;
    }
    if (trailingRefresh.current !== null) return;
    trailingRefresh.current = setTimeout(() => {
      trailingRefresh.current = null;
      lastLiveRefreshAt.current = Date.now();
      void refreshServers({ skipIfInFlight: true });
    }, LIVE_REFRESH_MIN_INTERVAL_MS - sinceLast);
  }, [refreshServers]);
  useLiveSubscription('rcon.status', onRconStatus);

  const bridge = useMemo<BridgeStatus | null>(
    () =>
      bridgeResource.error
        ? { connected: false, error: bridgeResource.error.message }
        : (bridgeResource.data ?? null),
    [bridgeResource.data, bridgeResource.error],
  );

  const { refresh: refreshBridge } = bridgeResource;
  const { refresh: refreshMetrics } = metricsResource;
  const { refresh: refreshAudit } = auditResource;
  const { refresh: refreshReady } = readyResource;
  const { refresh: refreshWorkers } = workersResource;
  const { refresh: refreshInfo } = infoResource;
  const refreshAll = useCallback(async () => {
    await Promise.all([
      refreshBridge(),
      refreshMetrics(),
      refreshServers(),
      refreshAudit(),
      refreshReady(),
      refreshWorkers(),
      refreshInfo(),
    ]);
  }, [
    refreshBridge,
    refreshMetrics,
    refreshServers,
    refreshAudit,
    refreshReady,
    refreshWorkers,
    refreshInfo,
  ]);

  return {
    bridge,
    info: infoResource.data ?? null,
    infoError: infoResource.error?.message ?? null,
    metrics: metricsResource.error ? null : (metricsResource.data ?? null),
    metricsError: metricsResource.error?.message ?? null,
    servers: serversResource.error ? NO_SERVERS : (serversResource.data?.items ?? NO_SERVERS),
    serversError: serversResource.error?.message ?? null,
    serversLoading: serversResource.loading,
    recent: auditResource.data?.items ?? NO_AUDIT_ROWS,
    auditError: auditResource.error?.message ?? null,
    auditLoading: auditResource.loading,
    ready: readyResource.error ? null : (readyResource.data ?? null),
    readyError: readyResource.error?.message ?? null,
    workers: workersResource.error ? NO_WORKERS : (workersResource.data?.items ?? NO_WORKERS),
    workersError: workersResource.error?.message ?? null,
    refreshServers: useCallback(() => refreshServers(), [refreshServers]),
    refreshAll,
  };
}
