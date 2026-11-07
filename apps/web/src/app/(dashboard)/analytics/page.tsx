import { redirect } from 'next/navigation';
import { pageTitle } from '@/lib/page-title';

export const dynamic = 'force-dynamic';

export const metadata = pageTitle('nav.statistics');

/**
 * The match summary used to live at `/analytics`. It is the statistics page
 * now; this keeps an old link on the same server and period.
 */
export default async function AnalyticsRedirect({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const query = new URLSearchParams();
  for (const key of ['server', 'days', 'from', 'to'] as const) {
    const value = raw[key];
    if (typeof value === 'string' && value) query.set(key, value);
  }
  const suffix = query.toString();
  redirect(suffix ? `/statistics?${suffix}` : '/statistics');
}
