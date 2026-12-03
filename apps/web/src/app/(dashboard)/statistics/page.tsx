import { redirect } from 'next/navigation';
import { Suspense } from 'react';
import { requireSession } from '@/lib/dal';
import { pageTitle } from '@/lib/page-title';
import { StatisticsBrowser } from './StatisticsBrowser';

export const dynamic = 'force-dynamic';

export const metadata = pageTitle('nav.statistics');

/**
 * `/statistics` — daily series (`events:view`); the match summary is gone
 * (garnison-backend has no `/analytics/dashboard`). A session without the
 * permission is sent back to the dashboard.
 * `?server=<id>` names one server; without it the figures cover every server.
 */
export default async function StatisticsPage() {
  const me = await requireSession();
  const canViewEvents = me.permissions.includes('events:view');
  if (!canViewEvents) {
    redirect('/dashboard');
  }

  return (
    <Suspense fallback={<p className="text-xs text-ink-3">Загружаем статистику</p>}>
      <StatisticsBrowser canViewEvents={canViewEvents} />
    </Suspense>
  );
}
