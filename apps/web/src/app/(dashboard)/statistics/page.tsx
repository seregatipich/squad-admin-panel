import { redirect } from 'next/navigation';
import { requireSession } from '@/lib/dal';
import { StatisticsBrowser } from './StatisticsBrowser';

export const dynamic = 'force-dynamic';

/**
 * `/statistics` — aggregated charts over a date range. The API route needs
 * `events:view`, so a session without it is sent back to the dashboard instead
 * of landing on a page whose every request fails.
 */
export default async function StatisticsPage() {
  const me = await requireSession();
  if (!me.permissions.includes('events:view')) {
    redirect('/dashboard');
  }

  return <StatisticsBrowser />;
}
