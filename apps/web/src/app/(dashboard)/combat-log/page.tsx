import { redirect } from 'next/navigation';
import { combatJournalHref } from '../events/combat';

/**
 * `/combat-log` — the backend has no separate combat feed across servers; the events journal
 * filtered to combat types (`damage`, `wound`, `death`, `revive`) takes its place.
 */
export default function CombatLogPage(): never {
  redirect(combatJournalHref());
}
