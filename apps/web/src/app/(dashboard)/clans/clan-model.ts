import type { BadgeTone } from '@/components/ui';
import type { ClanDto } from '@/lib/data/clans';
import { nameOrIdentity } from '@/lib/data/players';
import { formatDateOrDash } from '@/lib/format';

export const SOURCE_LABELS: Readonly<Record<string, string>> = {
  panel: 'Панель',
  rnsquadjs: 'RNSquadJS',
};

export function sourceLabel(source: string): string {
  return SOURCE_LABELS[source] ?? source;
}

/** The reserve-slot priority of a clan as a badge, or `null` when it has none. */
export function priorityBadge(
  clan: Pick<ClanDto, 'priority_expires_at'>,
  now: number,
): { tone: BadgeTone; label: string } | null {
  if (!clan.priority_expires_at) return null;
  const until = Date.parse(clan.priority_expires_at);
  if (Number.isNaN(until)) return null;
  return until > now
    ? { tone: 'good', label: `Приоритет до ${formatDateOrDash(clan.priority_expires_at)}` }
    : { tone: 'neutral', label: 'Приоритет истёк' };
}

/** ISO instant → `datetime-local` value in the browser's zone; `''` for none. */
export function toDateTimeInput(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** `datetime-local` value → ISO instant; `''` is `null`, an unreadable value `undefined`. */
export function fromDateTimeInput(value: string): string | null | undefined {
  if (value.trim() === '') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** Who the member is: nickname, else the labelled Steam / EOS id, else the player number. */
export function memberLabel(member: {
  player_id: number;
  name: string | null;
  steam_id: string | null;
  eos_id: string | null;
}): string {
  return nameOrIdentity(member.name, member.steam_id, member.eos_id, `Игрок #${member.player_id}`);
}
