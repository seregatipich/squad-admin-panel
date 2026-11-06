'use client';
import { memo, useCallback, useMemo, useState } from 'react';
import { DiskBreakdownModal } from '@/components/DiskBreakdownModal';
import { PageContainer } from '@/components/ui';
import { apiFetch } from '@/lib/api';
import { computeHostHealth } from '@/lib/host-health';
import { hasPermission, useMe } from '@/lib/me-context';
import { useApiResource } from '@/lib/use-polled-resource';
import { AnalyticsPanel } from './analytics-panel';
import { buildConnectionRows, ConnectionsHealth } from './ConnectionsHealth';
import { FleetStatus } from './FleetStatus';
import { buildFleetFocus } from './fleet-focus';
import { HostBlock } from './HostBlock';
import { RecentActivity } from './RecentActivity';
import { ServerCards } from './ServerCards';
import type { ActivityFilter } from './shared';
import type { DiskBreakdown } from './types';
import { useDashboardData } from './use-dashboard-data';

// Memoized so the 4 s poll does not re-render the heavy charts while their
// `servers` prop is unchanged.
const MemoAnalyticsPanel = memo(AnalyticsPanel);

export default function DashboardPage() {
  const {
    bridge,
    info,
    infoError,
    metrics,
    metricsError,
    servers,
    serversError,
    serversLoading,
    recent,
    auditError,
    auditLoading,
    ready,
    readyError,
    workers,
    workersError,
    refreshServers,
  } = useDashboardData();
  const [activityFilter, setActivityFilter] = useState<ActivityFilter>('all');
  // Panel permissions gate controls whose API route would answer 403; hidden until `/api/v1/me` answers.
  const { me } = useMe();
  const canViewServerAnalytics = hasPermission(me, 'server:view');
  // Auxiliary: a transient error keeps the last breakdown.
  const { data: diskBreakdown = null, setData: setDiskBreakdown } = useApiResource<DiskBreakdown>(
    '/api/v1/host/disk-usage',
    { intervalMs: 30_000 },
  );
  const [diskModalOpen, setDiskModalOpen] = useState(false);

  const openDiskModal = useCallback(() => setDiskModalOpen(true), []);

  const refreshDiskBreakdown = useCallback(async (): Promise<DiskBreakdown | null> => {
    try {
      const payload = await apiFetch<DiskBreakdown>('/api/v1/host/disk-usage?refresh=1');
      setDiskBreakdown(payload);
      return payload;
    } catch {
      return null;
    }
  }, [setDiskBreakdown]);

  const runningCount = servers.filter((s) => s.status === 'running').length;
  const playersOnline = servers.reduce((acc, s) => acc + (s.player_count ?? 0), 0);

  const alerts: string[] = [];
  if (bridge && !bridge.connected) alerts.push(`Bridge: ${bridge.error ?? 'нет соединения'}`);
  if (serversError) alerts.push('Серверы: не удалось получить список');
  for (const s of servers) {
    if (s.status === 'failed') alerts.push(`${s.display_name}: сбой`);
    if (s.status === 'running' && s.rcon_state && s.rcon_state !== 'connected') {
      alerts.push(`${s.display_name}: RCON ${s.rcon_state}`);
    }
  }

  const health = useMemo(() => computeHostHealth(info, metrics, bridge), [info, metrics, bridge]);
  // The 4 s poll replaces `servers` with an equal-by-content array; keying on id/name pairs keeps the
  // panels' `servers` prop referentially stable so the memoized panels do not re-render.
  const analyticsServersKey = servers.map((s) => `${s.id}\u0000${s.display_name}`).join('\n');
  // biome-ignore lint/correctness/useExhaustiveDependencies: rebuilt only when an id or name changes, not on every poll
  const analyticsServers = useMemo(
    () => servers.map((s) => ({ id: s.id, display_name: s.display_name })),
    [analyticsServersKey],
  );
  const connectionRows = useMemo(
    () => buildConnectionRows(ready, bridge, workers, readyError, workersError),
    [ready, bridge, workers, readyError, workersError],
  );
  const connectionsHealthy = connectionRows.filter((r) => r.state === 'good').length;
  const focus = buildFleetFocus({
    alerts,
    healthLevel: health.level,
    healthReasons: health.reasons,
    playersOnline,
    runningCount,
    serversLoading,
    serversError: serversError !== null,
  });
  return (
    <PageContainer>
      <FleetStatus focus={focus} />

      {/* Колонки независимы и выровнены по верху. Аналитика стоит в левой колонке
          сразу под журналом, иначе под коротким журналом остаётся пустота рядом
          с длинным списком соединений. */}
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-12">
        <div className="contents lg:col-span-8 lg:flex lg:flex-col lg:gap-4">
          <div className="order-1 min-w-0 lg:order-none">
            <ServerCards
              servers={servers}
              loading={serversLoading}
              error={serversError}
              onRefresh={refreshServers}
            />
          </div>
          <div className="order-3 min-w-0 lg:order-none">
            <RecentActivity
              rows={recent}
              servers={servers}
              loading={auditLoading}
              error={auditError}
              filter={activityFilter}
              onFilter={setActivityFilter}
            />
          </div>
          {canViewServerAnalytics ? (
            <div className="order-5 min-w-0 lg:order-none">
              <MemoAnalyticsPanel servers={analyticsServers} />
            </div>
          ) : null}
        </div>
        <div className="contents lg:col-span-4 lg:flex lg:flex-col lg:gap-4">
          <div className="order-2 min-w-0 lg:order-none">
            <HostBlock
              bridge={bridge}
              info={info}
              infoError={infoError}
              metrics={metrics}
              metricsError={metricsError}
              health={health}
              diskBreakdown={diskBreakdown}
              onDiskClick={openDiskModal}
            />
          </div>
          <div className="order-4 min-w-0 lg:order-none">
            <ConnectionsHealth
              rows={connectionRows}
              healthyCount={connectionsHealthy}
              totalCount={connectionRows.length}
              bridgeConnected={bridge?.connected ?? false}
              workersError={workersError}
            />
          </div>
        </div>
      </div>

      <DiskBreakdownModal
        open={diskModalOpen}
        onOpenChange={setDiskModalOpen}
        initialData={diskBreakdown}
        onRefresh={refreshDiskBreakdown}
      />
    </PageContainer>
  );
}
