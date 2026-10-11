import type { ApiError } from '@/lib/api';

/**
 * Русский текст для машинного кода ошибки API (`{ "error": "<code>" }`).
 *
 * Код, которого нет в `messages`, и ответ без кода дают общую формулировку
 * `fallback` со статусом HTTP: оператор не должен видеть `squad_message_failed`
 * или `HTTP 502` без объяснения, а новый код API не должен ломать окно.
 *
 * @param error Ответ API с ошибочным статусом.
 * @param messages Русские формулировки по кодам ошибок конкретного маршрута.
 * @param fallback Начало общей формулировки, например «Не удалось отправить».
 */
export function describeApiError(
  error: ApiError,
  messages: Readonly<Record<string, string>>,
  fallback: string,
): string {
  const code = error.jsonBody<{ error?: unknown }>()?.error;
  const message = typeof code === 'string' && Object.hasOwn(messages, code) ? messages[code] : null;
  return message ?? `${fallback} (HTTP ${error.status})`;
}

const HOST_ACTION_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  bridge_unreachable: 'Агент хоста недоступен',
  docker_prune_failed: 'Очистка docker завершилась ошибкой',
  backup_run_failed: 'Скрипт резервного копирования завершился ошибкой',
  backup_restore_failed: 'Скрипт восстановления завершился ошибкой',
  confirm_required: 'Нужно подтверждение: введите идентификатор снимка',
};

/**
 * Причина отказа операции хоста (`POST /api/v1/host/*`: очистка docker, бэкап,
 * восстановление) для строки ошибки кнопки.
 *
 * Известный код ошибки даёт русскую формулировку; для неизвестного берётся
 * `detail` ответа, а если и его нет — статус HTTP.
 */
export function describeHostActionError(error: ApiError): string {
  const body = error.jsonBody<{ error?: unknown; detail?: unknown }>();
  const code = typeof body?.error === 'string' ? body.error : undefined;
  const message =
    code !== undefined && Object.hasOwn(HOST_ACTION_ERROR_MESSAGES, code)
      ? HOST_ACTION_ERROR_MESSAGES[code]
      : undefined;
  if (message) return message;
  return typeof body?.detail === 'string' ? body.detail : `HTTP ${error.status}`;
}
