import { useCallback } from 'react';
import { ApiError, apiFetch } from '@/lib/api';
import { getServerState } from '@/lib/data/servers';
import { usePolledResource } from '@/lib/use-polled-resource';
import { toAuditRows } from './audit-row';
import { loadServerRows } from './server-rows';
import type { AuditRow, ServerRow } from './types';

/**
 * The server list and the live state of the running ones. garnison-backend pushes no list-level
 * event the panel can use yet (`servers` is a per-server WS channel), so this is a poll.
 */
const SERVERS_POLL_MS = 15_000;
/** The audit feed changes slowly. */
const SLOW_POLL_MS = 20_000;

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
    async (signal) => ({
      items: await loadServerRows(await fetchJson('/api/v1/servers', signal), (id) =>
        getServerState(id, { signal }),
      ),
    }),
    { intervalMs: SERVERS_POLL_MS },
  );
  const auditResource = usePolledResource<{ items: AuditRow[] }>(
    'dashboard:audit',
    async (signal) => ({ items: toAuditRows(await fetchJson(AUDIT_PATH, signal)) }),
    { intervalMs: SLOW_POLL_MS },
  );
  const { refresh: refreshServers } = serversResource;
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
