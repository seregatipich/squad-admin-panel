import { useCallback, useEffect, useRef } from 'react';
import { ApiError, apiFetch } from '@/lib/api';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { usePolledResource } from '@/lib/use-polled-resource';
import { toAuditRows } from './audit-row';
import type { AuditRow, ServerRow } from './types';

/**
 * The server list is pushed by `server.status` / `rcon.status`; the poll is
 * only the backstop for what those events do not carry (A2S, factions).
 */
const SERVERS_POLL_MS = 15_000;
/** The audit feed changes slowly. */
const SLOW_POLL_MS = 20_000;
/** Live-bus nudges refetch the server list at most this often. */
const LIVE_REFRESH_MIN_INTERVAL_MS = 3000;

const NO_SERVERS: ServerRow[] = [];
const NO_AUDIT_ROWS: AuditRow[] = [];
/** garnison-backend `GET /audit` pages by `cursor`/`limit` (at most 200). */
const AUDIT_PATH = '/api/v1/audit?limit=25';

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
 * Everything the dashboard shows, each source on its own cadence and with its own error, so a
 * slow audit query does not hold back the server tiles. garnison-backend has no bridge status,
 * host info, disk usage, dependency or worker health and no dashboard analytics, so the
 * dashboard reads only `/servers` and `/audit`. A failed
 * source never keeps stale numbers on screen, except the audit feed, whose last rows stay next
 * to an error strip.
 *
 * Polls pause while the tab is hidden and resume on return (`usePolledResource`); a tick never
 * overlaps a request in flight.
 */
export function useDashboardData() {
  const serversResource = usePolledResource<{ items: ServerRow[] }>(
    'dashboard:servers',
    (signal) => fetchJson('/api/v1/servers', signal),
    { intervalMs: SERVERS_POLL_MS },
  );
  const auditResource = usePolledResource<{ items: AuditRow[] }>(
    'dashboard:audit',
    async (signal) => ({ items: toAuditRows(await fetchJson(AUDIT_PATH, signal)) }),
    { intervalMs: SLOW_POLL_MS },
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

  const { refresh: refreshAudit } = auditResource;
  const refreshAll = useCallback(async () => {
    await Promise.all([refreshServers(), refreshAudit()]);
  }, [refreshServers, refreshAudit]);

  return {
    servers: serversResource.error ? NO_SERVERS : (serversResource.data?.items ?? NO_SERVERS),
    serversError: serversResource.error?.message ?? null,
    serversLoading: serversResource.loading,
    recent: auditResource.data?.items ?? NO_AUDIT_ROWS,
    auditError: auditResource.error?.message ?? null,
    auditLoading: auditResource.loading,
    refreshServers: useCallback(() => refreshServers(), [refreshServers]),
    refreshAll,
  };
}
