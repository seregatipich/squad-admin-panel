import { redirect } from 'next/navigation';
import { combatJournalHref } from '../../../events/combat';

/** The server's combat log is its events journal narrowed to combat types. */
export default async function ServerCombatLogPage({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<never> {
  const { id } = await params;
  redirect(combatJournalHref(id));
}
