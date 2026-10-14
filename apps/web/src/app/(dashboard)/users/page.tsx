import { redirect } from 'next/navigation';
import { requireSession } from '@/lib/dal';
import { pageTitle } from '@/lib/page-title';
import { UsersBrowser } from './UsersBrowser';

export const dynamic = 'force-dynamic';

export const metadata = pageTitle('nav.administration');

/**
 * `/users` — panel-role registry, editable (assign/unassign) with `user:manage_roles`. Gated like `/vips` and `/suspects`:
 * `user:view` mirrors `GET /api/v1/users`, so a missing permission does not leave the page on its skeleton forever.
 */
export default async function UsersPage() {
  const me = await requireSession();
  if (!me.permissions.includes('user:view')) {
    redirect('/dashboard');
  }
  return <UsersBrowser />;
}
