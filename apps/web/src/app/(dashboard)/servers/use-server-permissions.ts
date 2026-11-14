import type { PermissionKey } from '@squad/shared-config/permissions';
import { useCallback } from 'react';
import { useMe } from '@/lib/me-context';

/**
 * Права текущего пользователя для кнопок жизненного цикла сервера.
 *
 * Права берутся из сессии панели (`MeProvider`). Пока ответ не пришёл, кнопки
 * скрыты, чтобы они не мигали у тех, кому недоступны. Если чтение профиля не
 * удалось, кнопки остаются доступными: решает API, и отказ придёт понятной
 * ошибкой — так же поступает мастер восстановления из архива.
 *
 * @returns `can(permission)` — разрешено ли действие; `permission` — ключ каталога прав
 * (`PermissionKey`), например `server:start`, поэтому опечатка не пройдёт проверку типов.
 */
export function useServerPermissions(): { can: (permission: PermissionKey) => boolean } {
  const { me, loading } = useMe();
  const can = useCallback(
    (permission: PermissionKey) => {
      if (me && Array.isArray(me.permissions)) return me.permissions.includes(permission);
      return !loading;
    },
    [me, loading],
  );
  return { can };
}
