export type BadgeTone = 'neutral' | 'danger' | 'warning';

/** A server option for the primary-server and match-filter selects, shared by both clan pages. */
export interface ServerOption {
  id: string;
  display_name: string;
}

/** The subset of `/api/v1/me` both clan pages need to gate the "manage clans" UI. */
export interface MeResponse {
  can_manage_clans: boolean;
}

export interface PriorityBadge {
  label: string;
  tone: BadgeTone;
}

const DAY_MS = 86_400_000;

/**
 * Maps a clan's `priority_expires_at` to a Russian status badge: no deadline
 * renders as «Бессрочно», a past/now deadline as «Истёк», and a future
 * deadline as «через N дн.» (rounded up so a same-day deadline still reads
 * as at least 1 day away).
 */
export function priorityBadge(
  priorityExpiresAt: string | null,
  now: Date = new Date(),
): PriorityBadge {
  if (priorityExpiresAt === null) {
    return { label: 'Бессрочно', tone: 'neutral' };
  }
  const expiresAt = new Date(priorityExpiresAt);
  const diffMs = expiresAt.getTime() - now.getTime();
  if (diffMs <= 0) {
    return { label: 'Истёк', tone: 'danger' };
  }
  const days = Math.ceil(diffMs / DAY_MS);
  return { label: `через ${days} дн.`, tone: 'warning' };
}

export type ClanSortField = 'name' | 'members' | 'priority';
export type SortOrder = 'asc' | 'desc';

/**
 * Russian reasons for the `error` codes the clan routes answer with
 * (`apps/api/src/routes/clans/`), phrased to follow a prefix such as
 * «Не удалось сохранить изменения: ».
 */
const CLAN_ERROR_REASONS: Record<string, string> = {
  forbidden: 'недостаточно прав',
  unauthenticated: 'сессия истекла, войдите заново',
  invalid_body: 'некорректные данные',
  clan_not_found: 'клан не найден',
  clan_name_taken: 'название уже занято',
  clan_tag_taken: 'один из тегов уже занят другим кланом',
  name_not_single_line: 'название должно быть в одну строку',
  tag_contains_comma: 'тег не может содержать запятую',
  invalid_primary_server: 'выбран недопустимый сервер',
  priority_capacity_exceeded: 'слотов приоритета меньше, чем уже выдано участникам',
  player_not_found: 'игрок не найден',
  player_already_in_clan: 'игрок уже состоит в клане',
  member_not_found: 'участник не найден в клане',
  cannot_demote_leader: 'главу нельзя понизить — сначала передайте лидерство',
  sole_leader_removal: 'единственного главу нельзя удалить — сначала передайте лидерство',
  already_leader: 'игрок уже глава клана',
  leader_conflict: 'у клана уже есть глава',
  leadership_conflict: 'лидерство только что изменилось — обновите страницу и повторите',
  update_failed: 'сервер не смог сохранить изменение',
};

/**
 * Russian reason for an API error code. An unmapped code is reported as an
 * unknown error rather than echoed: a raw code never reaches the operator.
 *
 * @param code The `error` field of the response body, or the HTTP status when
 *   the body carried none.
 */
export function clanErrorReason(code: string | number | undefined): string {
  return (code !== undefined && CLAN_ERROR_REASONS[String(code)]) || 'неизвестная ошибка';
}
