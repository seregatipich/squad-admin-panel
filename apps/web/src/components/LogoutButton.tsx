'use client';
import { useState } from 'react';
import { t } from '@/i18n/translate';
import { apiResult } from '@/lib/api';
import { invalidateReadCache } from '@/lib/read-cache';

/**
 * Завершает сессию и уводит на страницу входа. Переход выполняется всегда: оставлять оператора с протухшей сессией хуже, чем показать вход.
 * Если сервер ответил ошибкой, сессия жива, поэтому вход открывается с `?error=logout_failed` и не перенаправляет обратно.
 * Кэш чтений сбрасывается до перехода, чтобы ответы прежней сессии не пережили выход.
 */
export async function logout(): Promise<void> {
  let destination = '/login';
  try {
    const response = await apiResult<unknown>('/api/v1/auth/logout', {
      method: 'POST',
      json: {},
      discardBody: true,
    });
    if (!response.ok) destination = '/login?error=logout_failed';
  } catch {
    // Сеть недоступна: страница входа сама проверит, жива ли сессия.
  }
  invalidateReadCache();
  window.location.href = destination;
}

/** Выход из панели. Не красный: по дизайн-системе (§5) критический цвет закреплён за необратимым разрушением данных. */
export function LogoutButton() {
  const [pending, setPending] = useState(false);
  return (
    <button
      type="button"
      disabled={pending}
      className="inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-ctl px-2 text-ink-2 transition-colors hover:bg-raised hover:text-ink disabled:opacity-40 pointer-coarse:h-10"
      onClick={() => {
        setPending(true);
        void logout();
      }}
    >
      {t('nav.logout')}
    </button>
  );
}
