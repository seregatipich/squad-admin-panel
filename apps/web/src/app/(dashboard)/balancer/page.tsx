import { redirect } from 'next/navigation';
import { requireSession } from '@/lib/dal';
import { pageTitle } from '@/lib/page-title';
import { BalancerBrowser } from './BalancerBrowser';

export const dynamic = 'force-dynamic';

export const metadata = pageTitle('nav.balancer');

/**
 * `/balancer` — the team-balancer operator surface: dry-run proposals pushed in by the upstream
 * SquadJS exporter, plus the rules deciding when a proposal counts as an imbalance. Review and
 * configuration only; nothing here moves a player on a live server.
 *
 * The server-side `balancer:view` gate is the real one; the sidebar filter is cosmetic.
 */
export default async function BalancerPage() {
  const me = await requireSession();
  if (!me.permissions.includes('balancer:view')) {
    redirect('/dashboard');
  }

  return <BalancerBrowser canEdit={me.permissions.includes('balancer:edit')} />;
}
