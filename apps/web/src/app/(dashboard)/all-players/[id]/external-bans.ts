interface ExternalBanItem {
  id: string;
  nickname: string | null;
  reason: string | null;
  admin_name: string | null;
  issued_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  is_active: boolean;
  is_permanent: boolean;
}

interface ExternalBanSourceGroup {
  source: { id: string; name: string; trust_level: string; discord_url: string | null };
  bans: ExternalBanItem[];
  active_count: number;
}

export interface PlayerExternalBansResponse {
  sources: ExternalBanSourceGroup[];
  active_source_count: number;
  total: number;
}

const TRUST_LEVEL_LABELS: Record<string, string> = {
  trusted: 'Доверенный',
  normal: 'Обычный',
  low: 'Низкий',
};

export function trustLevelLabel(level: string): string {
  return TRUST_LEVEL_LABELS[level] ?? level;
}

/**
 * Whether a count declines as prepositional-singular («банлисте») or plural («банлистах»):
 * singular only when the last digit is 1 and the last two are not 11.
 */
function isSingularDeclension(n: number): boolean {
  const lastTwo = n % 100;
  const lastOne = n % 10;
  return lastOne === 1 && lastTwo !== 11;
}

/**
 * Player-card badge label for "found in N external banlists"; n=0 renders the green
 * "not found" phrase.
 */
export function foundBadgeLabel(n: number): string {
  if (n <= 0) return 'Не найден во внешних банлистах';
  if (isSingularDeclension(n)) return `Найден в ${n} внешнем банлисте`;
  return `Найден в ${n} внешних банлистах`;
}

export interface BanStatusLike {
  is_active: boolean;
  is_permanent: boolean;
}

/**
 * Подпись статуса одного внешнего бана: перманентный, временный или снятый. Только текст:
 * цвет выбирает разметка через тон `Badge`.
 */
export function banStatusBadge(ban: BanStatusLike): { label: string } {
  if (!ban.is_active) return { label: 'Неактивен' };
  if (ban.is_permanent) return { label: 'Перманентный' };
  return { label: 'Временный' };
}
