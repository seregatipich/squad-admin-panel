import type { RoleColor } from '@squad/shared-config/role-colors';

/**
 * «Роли игроков» (спека редизайна §2.F, решения §4b.1, §4b.2): сегменты, слияние выдачи по
 * нескольким ролям и короткая подпись срока. API не меняется: сегмент — это набор ролей, а
 * список сегмента — параллельные запросы по одной роли, объединённые здесь.
 */

/** Строка списка: `GET /api/v1/users` или, для «Истекают скоро», `GET /api/v1/role-assignments`. */
export interface PlayerRoleRow {
  id: string;
  steam_id64: string | null;
  /** Есть только в ответе `/role-assignments`. */
  eos_id?: string | null;
  canonical_name: string;
  last_seen_at: string;
  role: { id: string; name: string; color: RoleColor; is_system_role?: boolean };
  role_expires_at: string | null;
  role_comment: string | null;
  /** Boolean only — the raw Discord id never reaches this list. */
  discord_linked?: boolean;
}

/** Роль, как её отдаёт `GET /api/v1/roles` (нужные странице поля). */
export interface RoleInfo {
  id: string;
  name: string;
  color: RoleColor;
  is_system_role: boolean;
  panel_access?: boolean;
  squad_permissions?: string[];
  assigned_users_count?: number;
}

export type Segment = 'staff' | 'vip' | 'all';

export const SEGMENTS: readonly Segment[] = ['staff', 'vip', 'all'];

export function parseSegment(value: string | null | undefined): Segment {
  return value === 'staff' || value === 'vip' ? value : 'all';
}

/**
 * Персонал — роль с доступом к панели или с Squad-правом `canseeadminchat` (§4b.1); VIP —
 * остальные. Owner попадает в «Персонал» по `panel_access`.
 */
export function roleSegment(role: RoleInfo): 'staff' | 'vip' {
  return role.panel_access === true || (role.squad_permissions ?? []).includes('canseeadminchat')
    ? 'staff'
    : 'vip';
}

/** Роли сегмента; у «Все» — все роли. */
export function rolesOfSegment(roles: readonly RoleInfo[], segment: Segment): RoleInfo[] {
  return segment === 'all' ? [...roles] : roles.filter((role) => roleSegment(role) === segment);
}

/** Счётчик сегмента — сумма `assigned_users_count` его ролей. */
export function segmentCount(roles: readonly RoleInfo[], segment: Segment): number {
  return rolesOfSegment(roles, segment).reduce(
    (sum, role) => sum + (role.assigned_users_count ?? 0),
    0,
  );
}

/**
 * Объединяет страницы нескольких запросов: без дублей по `id` (первое вхождение остаётся),
 * по «Был(а)» от свежих к старым, при равенстве — по `id` убыванием, как сортирует `/users`.
 */
export function mergeRows(lists: readonly (readonly PlayerRoleRow[])[]): PlayerRoleRow[] {
  const seen = new Set<string>();
  const merged: PlayerRoleRow[] = [];
  for (const list of lists) {
    for (const row of list) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      merged.push(row);
    }
  }
  return merged.sort((a, b) => {
    const diff = Date.parse(b.last_seen_at) - Date.parse(a.last_seen_at);
    if (diff !== 0 && !Number.isNaN(diff)) return diff;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  });
}

/** Поиск по уже загруженным строкам: ник или SteamID64 / EOS ID целиком (для `/role-assignments`, у которого нет `q`). */
export function matchesQuery(row: PlayerRoleRow, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return (
    row.canonical_name.toLowerCase().includes(needle) ||
    row.steam_id64 === needle ||
    (row.eos_id ?? '').toLowerCase() === needle
  );
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Сколько дней «до» считается «скоро» — подсветка `warn` (спека §2.F). */
export const EXPIRY_SOON_DAYS = 7;

/**
 * Срок роли одной строкой: «бессрочно», «до 28.11 · 6 дн.», «истекла». Срок — конец дня по UTC
 * (как его записывает форма), поэтому день и месяц берутся в UTC. `soon` — осталось не больше
 * {@link EXPIRY_SOON_DAYS} дней.
 */
export function formatExpiryShort(
  expiresAt: string | null | undefined,
  now: number = Date.now(),
): { text: string; soon: boolean } {
  if (!expiresAt) return { text: 'бессрочно', soon: false };
  const at = Date.parse(expiresAt);
  if (Number.isNaN(at)) return { text: 'некорректный срок', soon: false };
  const left = at - now;
  if (left <= 0) return { text: 'истекла', soon: true };
  const date = new Date(at);
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const days = Math.ceil(left / DAY_MS);
  return { text: `до ${dd}.${mm} · ${days} дн.`, soon: days <= EXPIRY_SOON_DAYS };
}

/** Быстрые сроки формы выдачи (§4b.6). */
export type QuickDuration = 'forever' | '7' | '30' | 'date';

/**
 * Дата окончания для быстрого срока — `YYYY-MM-DD` через `days` дней от сегодняшнего дня по UTC;
 * дальше она идёт тем же путём, что и дата из календаря (`buildRoleAssignPayload`).
 */
export function quickExpiryDate(days: number, now: Date = new Date()): string {
  const base = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return new Date(base + days * DAY_MS).toISOString().slice(0, 10);
}
