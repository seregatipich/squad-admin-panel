import { redirect } from 'next/navigation';
import { Suspense } from 'react';
import { requireSession } from '@/lib/dal';
import { pageTitle } from '@/lib/page-title';
import { StatisticsBrowser } from './StatisticsBrowser';

export const dynamic = 'force-dynamic';

export const metadata = pageTitle('nav.statistics');

/**
 * `/statistics` — daily series (`events:view`) and the match summary
 * (`server:view`). A session with neither is sent back to the dashboard.
 * `?server=<id>` names one server; without it the figures cover every server.
 */
export default async function StatisticsPage() {
  const me = await requireSession();
  const canViewEvents = me.permissions.includes('events:view');
  const canViewAnalytics = me.permissions.includes('server:view');
  if (!canViewEvents && !canViewAnalytics) {
    redirect('/dashboard');
  }

  return (
    <Suspense fallback={<p className="text-xs text-ink-3">Загружаем статистику</p>}>
      <StatisticsBrowser canViewEvents={canViewEvents} canViewAnalytics={canViewAnalytics} />
    </Suspense>
  );
}
