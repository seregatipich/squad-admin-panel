import { requireSession } from '@/lib/dal';
import { pageTitle } from '@/lib/page-title';
import { MeBrowser } from './MeBrowser';

export const dynamic = 'force-dynamic';

export const metadata = pageTitle('title.me');

/**
 * Self-service VIP page in the `(me)` route group, whose layout requires a session but no panel access — the only page
 * a player without `panel_access` can reach.
 */
export default async function MePage() {
  const me = await requireSession();
  return <MeBrowser displayName={me.canonical_name} />;
}
