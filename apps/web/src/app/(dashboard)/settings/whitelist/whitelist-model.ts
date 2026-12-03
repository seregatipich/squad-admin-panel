import { nameOrIdentity } from '@/lib/data/players';
import type {
  WhitelistMemberView,
  WhitelistRequestView,
  WhitelistState,
} from '@/lib/data/whitelist';

/** Russian label of a request state. */
export const STATE_LABEL: Readonly<Record<WhitelistState, string>> = {
  pending: 'Ждёт решения',
  approved: 'Одобрена',
  rejected: 'Отклонена',
};

/** Badge tone of a request state. */
export const STATE_TONE = {
  pending: 'warn',
  approved: 'good',
  rejected: 'neutral',
} as const satisfies Record<WhitelistState, string>;

/** Who the row is about: nickname, else the labelled Steam / EOS id (members only carry EOS), else the panel's player number. */
export function playerLabel(row: WhitelistRequestView | WhitelistMemberView): string {
  return nameOrIdentity(
    row.player_name,
    row.steam_id,
    'eos_id' in row ? row.eos_id : null,
    `Игрок #${row.player_id}`,
  );
}

/** Server column: a known name, «Все серверы» for a global row, else the raw id. */
export function serverLabel(serverId: string | null, names: ReadonlyMap<string, string>): string {
  if (serverId === null) return 'Все серверы';
  return names.get(serverId) ?? serverId;
}

/** `datetime-local` value → ISO; `null` for empty, `undefined` when it does not parse. */
export function fromDateTimeInput(value: string): string | null | undefined {
  if (value.trim() === '') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** `true` when an ISO expiry is set and already past `now`. */
export function isExpired(expiresAt: string | null, now: number): boolean {
  return expiresAt !== null && Date.parse(expiresAt) <= now;
}
