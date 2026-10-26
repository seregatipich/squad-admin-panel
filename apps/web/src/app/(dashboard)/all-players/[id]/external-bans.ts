const TRUST_LEVEL_LABELS: Record<string, string> = {
  trusted: 'Доверенный',
  normal: 'Обычный',
  low: 'Низкий',
};

export function trustLevelLabel(level: string): string {
  return TRUST_LEVEL_LABELS[level] ?? level;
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
