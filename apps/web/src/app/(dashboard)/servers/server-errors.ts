import { ApiError } from '@/lib/api';

/**
 * Русские формулировки кодов ошибок, которые возвращают маршруты жизненного
 * цикла серверов (запуск, остановка, установка, обновление, архив). Сам код —
 * идентификатор для логов; оператору он ничего не говорит.
 */
const SERVER_ERROR_MESSAGES: Record<string, string> = {
  not_found: 'Сервер не найден: возможно, его уже удалили.',
  forbidden: 'Недостаточно прав для этого действия.',
  external_server: 'Это внешний сервер: панель не управляет его жизненным циклом.',
  depot_update_in_progress: 'Сейчас идёт обновление файлов игры. Дождитесь его окончания.',
  server_not_installed:
    'Сервер ещё не установлен. Запустите установку, прежде чем пускать его в работу.',
  server_not_installable:
    'Установка возможна только для нового сервера или после неудачной попытки.',
  install_in_progress: 'Установка уже идёт.',
  server_not_stoppable: 'Сервер сейчас нельзя остановить: он не запущен.',
  server_status_changed: 'Состояние сервера изменилось, пока шёл запрос. Обновите страницу.',
  server_must_be_stopped: 'Сначала остановите сервер.',
  servers_running: 'Обновление меняет общий depot всех серверов хоста. Сначала остановите серверы.',
  slug_in_use: 'Такой идентификатор уже занят другим сервером.',
  port_conflict: 'Один или несколько портов уже заняты другим сервером.',
  duplicate_ports: 'Все четыре порта сервера должны различаться.',
  archive_settings_missing: 'В архиве нет сохранённых настроек сервера.',
  archive_not_found: 'Архивная запись не найдена.',
  container_stop_failed: 'Контейнер не удалось остановить, поэтому он не был перезапущен.',
  bridge_unavailable: 'Мост к хосту недоступен. Попробуйте позже.',
  schedule_in_past: 'Время запуска уже прошло: выберите момент в будущем.',
  hysteresis_must_be_below_live_at: 'Гистерезис должен быть меньше порога live.',
  server_running: 'Порты меняются только на остановленном сервере.',
  ufw_update_failed: 'Не удалось обновить правила файрвола — настройки не сохранены.',
  license_incomplete: 'Нужны и ID, и ключ лицензии: по одному из них лицензию не сохранить.',
  missing_schedule: 'Укажите время запуска или cron-расписание.',
  invalid_recurrence: 'Неверное cron-выражение (5 полей, UTC).',
  interval_too_short: 'Расписание слишком частое: минимальный интервал оповещения — 5 минут.',
  invalid_params: 'Не заполнены параметры задачи (слой или текст оповещения).',
  unknown_layer: 'Такого слоя нет в каталоге.',
  invalid_layer_name: 'Некорректное имя слоя.',
  server_ids_only_for_broadcast: 'Несколько серверов можно выбрать только для оповещения.',
  duplicate_weekday: 'На один день недели может быть только один профиль.',
  duplicate_profile_name: 'Названия профилей не должны повторяться.',
  bridge_read_failed: 'Не удалось прочитать файл на хосте. Попробуйте позже.',
};

/**
 * Подпись по HTTP-статусу — на случай, когда API не прислал код ошибки или
 * код не входит в {@link SERVER_ERROR_MESSAGES}.
 */
function messageForStatus(status: number): string {
  if (status === 400) return 'Некорректные данные: проверьте введённые значения.';
  if (status === 401) return 'Сессия истекла: войдите в панель заново.';
  if (status === 403) return 'Недостаточно прав для этого действия.';
  if (status === 404) return 'Сервер не найден: возможно, его уже удалили.';
  if (status === 409) return 'Действие конфликтует с текущим состоянием сервера.';
  if (status >= 500) return 'Ошибка на стороне сервера панели. Подробности — в журнале API.';
  return `Запрос отклонён (HTTP ${status}).`;
}

/**
 * Русская подпись для кода ошибки API.
 *
 * @param code Значение поля `error` из JSON-ответа.
 * @returns Формулировка или `null`, если код не известен.
 */
export function serverErrorMessage(code: string | undefined | null): string | null {
  if (!code) return null;
  return SERVER_ERROR_MESSAGES[code] ?? null;
}

/**
 * Сообщение об ошибке запроса для оператора, всегда по-русски: сначала код
 * `error` из тела ответа, затем статус; сырой JSON и английский `message`
 * API не показываются. Не-API ошибка (сеть, обрыв, таймаут) описывается как
 * потеря связи с API.
 *
 * @param error Исключение запроса или {@link ApiError}, полученный из `apiResult`.
 */
export function describeServerApiError(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Не удалось связаться с API. Проверьте соединение.';
  const body = error.jsonBody<{ error?: unknown }>();
  const code = typeof body?.error === 'string' ? body.error : undefined;
  return serverErrorMessage(code) ?? messageForStatus(error.status);
}
