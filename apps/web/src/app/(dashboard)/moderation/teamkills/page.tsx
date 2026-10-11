import { pageTitle } from '@/lib/page-title';
import { TeamkillsBrowser } from './TeamkillsBrowser';

export const metadata = pageTitle('nav.teamkills');

export default function TeamkillsPage() {
  return <TeamkillsBrowser />;
}
