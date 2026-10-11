import { useCallback } from 'react';
import { useApiResource } from '@/lib/use-polled-resource';

/**
 * Права текущего пользователя для кнопок жизненного цикла сервера.
 *
 * Права берутся из `/api/v1/me`. Пока ответ не пришёл, кнопки скрыты, чтобы
 * они не мигали у тех, кому недоступны. Если чтение профиля не удалось, кнопки
 * остаются доступными: решает API, и отказ придёт понятной ошибкой — так же
 * поступает мастер восстановления из архива.
 *
 * @returns `can(permission)` — разрешено ли действие, например `server:start`.
 */
export function useServerPermissions(): { can: (permission: string) => boolean } {
  const { data: me, loading } = useApiResource<{ permissions?: string[] }>('/api/v1/me');
  const can = useCallback(
    (permission: string) => {
      if (me && Array.isArray(me.permissions)) return me.permissions.includes(permission);
      return !loading;
    },
    [me, loading],
  );
  return { can };
}
