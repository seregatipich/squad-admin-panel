import type { PermissionDef } from '@squad/shared-config/permissions';

/**
 * Русские подписи прав панели там, где в `@squad/shared-config/permissions` осталась английская
 * или смешанная строка («Stop (graceful)», «Temp ban», сырые `max_players`, `app_update`).
 * Только отображение: ключи и состав прав не меняются; остальные подписи берутся как есть.
 */
const RU_PERMISSION_LABEL: Readonly<Record<string, string>> = {
  'server:start': 'Запуск сервера',
  'server:stop': 'Остановка сервера (штатная)',
  'server:force_stop': 'Принудительная остановка (kill)',
  'server:restart': 'Перезапуск сервера',
  'server:edit_settings': 'Лимиты ресурсов, порты, число слотов',
  'server:update': 'Обновление сервера через SteamCMD (общий depot всех серверов)',
  'config:view': 'Читать файлы .cfg',
  'config:edit': 'Редактировать конфиги в редакторе панели',
  'mod:kick': 'Кикать игроков из панели',
  'mod:warn': 'Предупреждения',
  'mod:ban_temp': 'Временный бан',
  'mod:ban_perm': 'Постоянный бан',
  'mod:unban': 'Снятие бана',
  'host:view': 'Сведения о хосте на панели',
  'host:metrics': 'Метрики хоста: процессор, память, диск, сеть и история',
  'host:manage': 'Управление хост-демоном (перезапуск bridge)',
  'audit:view': 'Читать журнал аудита',
  'events:view': 'Журнал игровых событий',
  'backup:restore': 'Восстановление из снимка',
  'api_token:create': 'Создавать API-токены',
  'api_token:revoke': 'Отзывать API-токены',
};

/** Подпись права для интерфейса: русская замена, если она есть, иначе исходная подпись. */
export function permissionLabel(permission: Pick<PermissionDef, 'key' | 'label'>): string {
  return RU_PERMISSION_LABEL[permission.key] ?? permission.label;
}
