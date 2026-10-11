import { ApiError, describeHttpError } from '@/lib/api';

/** Russian captions for the API error codes of the report endpoints. */
const REPORT_ERROR_MESSAGES: Record<string, string> = {
  forbidden: 'Недостаточно прав для этого действия.',
  report_not_found: 'Жалоба не найдена: возможно, она уже удалена.',
  report_target_unresolved: 'У жалобы не определён игрок, на которого она подана.',
  report_reporter_unresolved: 'У жалобы не определён автор.',
  target_offline:
    'Игрок сейчас не на сервере: предупредить или кикнуть можно только онлайн-игрока.',
  target_identity_missing: 'Не удалось определить игровой идентификатор игрока.',
  alt_details_forbidden: 'Нет права просматривать данные об альтернативных аккаунтах.',
  invalid_alt_selection: 'Выбраны аккаунты, не подтверждённые как альтернативные.',
  alt_identity_missing:
    'Не удалось определить игровой идентификатор одного из выбранных аккаунтов.',
  action_failed: 'Сервер не подтвердил выполнение команды.',
  reporter_offline: 'Репортёр не в сети.',
  no_pending_reports: 'Нет открытых жалоб для закрытия: возможно, их уже обработали.',
  report_status_changed:
    'Статус жалобы уже изменил другой обработчик. Данные обновлены, повторите действие.',
  rcon_unavailable: 'Сервер игры сейчас недоступен.',
};

/**
 * Russian caption for a failed report request: a known API error code maps to
 * its own sentence, any other API failure to a generic one that keeps the HTTP
 * status, and a non-API failure (network error) to its own message.
 */
export function describeReportError(error: unknown): string {
  if (!(error instanceof ApiError)) return describeHttpError(error);
  const code = error.jsonBody<{ error?: unknown }>()?.error;
  const known = typeof code === 'string' ? REPORT_ERROR_MESSAGES[code] : undefined;
  return known ?? `Не удалось выполнить действие (HTTP ${error.status}).`;
}
