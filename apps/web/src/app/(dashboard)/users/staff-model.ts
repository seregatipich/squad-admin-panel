import { nameOrIdentity } from '@/lib/data/players';
import type { AssignmentView, RoleView } from '@/lib/data/roles';

/** Machine codes of the role assignment routes (`roles/service.rs`), as banner text. */
export const ROLE_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  unknown_role: 'Роль не найдена — возможно, её удалили.',
  unknown_server: 'Сервер не найден.',
  own_role: 'Свои роли менять нельзя.',
  last_owner: 'Это последний владелец панели — его роль снять нельзя.',
  invalid_expiry: 'Срок окончания должен быть в будущем.',
  already_assigned: 'У игрока уже есть эта роль в этой области.',
  staff_role_exists: 'У игрока уже есть роль персонала в этой области — сначала снимите её.',
  not_found: 'Назначение не найдено — возможно, его уже сняли.',
};

/** Who holds the role: the nickname the backend knows, else the labelled Steam / EOS id, else the player number. */
export function assigneeLabel(
  row: Pick<AssignmentView, 'player_name' | 'steam_id' | 'eos_id' | 'player_id'>,
): string {
  return nameOrIdentity(row.player_name, row.steam_id, row.eos_id, `Игрок #${row.player_id}`);
}

/** «Модератор · ранг 40», «VIP · особая роль». */
export function roleLabel(role: Pick<RoleView, 'name' | 'kind' | 'rank'>): string {
  if (role.kind === 'special') return `${role.name} · особая роль`;
  return role.rank === null ? role.name : `${role.name} · ранг ${role.rank}`;
}

/** Staff roles first by rank (highest first), then special roles by name. */
export function sortRoles(roles: readonly RoleView[]): RoleView[] {
  return [...roles].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'staff' ? -1 : 1;
    if (a.kind === 'staff') return (b.rank ?? 0) - (a.rank ?? 0);
    return a.name.localeCompare(b.name, 'ru');
  });
}

/**
 * `datetime-local` value → ISO instant for `expires_at`; empty is «бессрочно» (`null`).
 * Returns `undefined` for a value that is not a date.
 */
export function expiryFromInput(value: string): string | null | undefined {
  if (value.trim() === '') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}
