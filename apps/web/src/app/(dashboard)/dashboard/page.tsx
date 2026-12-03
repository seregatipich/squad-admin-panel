'use client';
import { useState } from 'react';
import { PageContainer } from '@/components/ui';
import { FleetStatus } from './FleetStatus';
import { buildFleetFocus } from './fleet-focus';
import { RecentActivity } from './RecentActivity';
import { ServerCards } from './ServerCards';
import type { ActivityFilter } from './shared';
import { useDashboardData } from './use-dashboard-data';

/**
 * Fleet overview: server tiles and recent audit activity. The host block, the
 * connection health list, the disk breakdown and the match analytics are gone:
 * garnison-backend has no bridge status, host info, disk usage, dependency or
 * worker health and no analytics endpoint.
 */
export default function DashboardPage() {
  const {
    servers,
    serversError,
    serversLoading,
    recent,
    auditError,
    auditLoading,
    refreshServers,
  } = useDashboardData();
  const [activityFilter, setActivityFilter] = useState<ActivityFilter>('all');

  const runningCount = servers.filter((s) => s.status === 'running').length;
  const playersOnline = servers.reduce((acc, s) => acc + (s.live?.players ?? 0), 0);

  const alerts: string[] = [];
  if (serversError) alerts.push('Серверы: не удалось получить список');
  for (const s of servers) {
    if (s.status === 'failed') {
      alerts.push(`${s.display_name}: ${s.observed_state === 'crashed' ? 'упал' : 'сбой'}`);
    }
    if (s.observed_state === 'running' && s.live?.stale) {
      alerts.push(`${s.display_name}: нет связи с мостом`);
    }
  }

  const focus = buildFleetFocus({
    alerts,
    healthLevel: 'unknown',
    healthReasons: [],
    playersOnline,
    runningCount,
    serversLoading,
    serversError: serversError !== null,
  });
  return (
    <PageContainer>
      <FleetStatus focus={focus} />
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4">
        <div className="min-w-0">
          <ServerCards
            servers={servers}
            loading={serversLoading}
            error={serversError}
            onRefresh={refreshServers}
          />
        </div>
        <div className="min-w-0">
          <RecentActivity
            rows={recent}
            servers={servers}
            loading={auditLoading}
            error={auditError}
            filter={activityFilter}
            onFilter={setActivityFilter}
          />
        </div>
      </div>
    </PageContainer>
  );
}
