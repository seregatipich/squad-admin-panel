import { redirect } from 'next/navigation';
import { requireSession } from '@/lib/dal';
import { pageTitle } from '@/lib/page-title';
import { StaffBrowser } from './StaffBrowser';

export const dynamic = 'force-dynamic';

export const metadata = pageTitle('nav.playerRoles');

/**
 * `/users` — who holds which role (`GET /staff`, `GET /roles/{id}/members`); granting and revoking
 * need `roles:assign`. Gated on `roles:read`, the permission of every read the page makes.
 */
export default async function UsersPage() {
  const me = await requireSession();
  if (!me.permissions.includes('roles:read')) {
    redirect('/dashboard');
  }
  return <StaffBrowser />;
}
