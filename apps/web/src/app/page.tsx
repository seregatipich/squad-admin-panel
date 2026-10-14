import { redirect } from 'next/navigation';
import { getSession } from '@/lib/dal';

export const dynamic = 'force-dynamic';

/**
 * Post-login entry point. A session is possible for a player without `panel_access`, and `/dashboard`'s layout renders the
 * admin shell whose widgets call panel-gated routes, so such a player goes to the self-service page instead.
 *
 * The panel check is the permission set itself: `derivePanelPermissions` (`apps/api/src/lib/rbac.ts`) hands every
 * catalogue key without a flag gate to anyone with `panel_access`, so an empty set proves its absence.
 */
export default async function RootPage() {
  const me = await getSession();
  if (!me) redirect('/login');
  if (me.permissions.length === 0) redirect('/me');
  redirect('/dashboard');
}
