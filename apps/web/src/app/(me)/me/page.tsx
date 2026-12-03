import { requireSession } from '@/lib/dal';
import { pageTitle } from '@/lib/page-title';
import { MeProfile } from './MeProfile';

export const dynamic = 'force-dynamic';

export const metadata = pageTitle('title.me');

/**
 * Self-service profile in the `(me)` route group, whose layout requires a session but no panel
 * access — the page a player without panel permissions lands on.
 */
export default async function MePage() {
  const me = await requireSession();
  return <MeProfile me={me} />;
}
