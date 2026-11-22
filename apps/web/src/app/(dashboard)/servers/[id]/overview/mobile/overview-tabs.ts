'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect } from 'react';

export const OVERVIEW_TABS = ['players', 'chat', 'map', 'logs'] as const;
export type OverviewTab = (typeof OVERVIEW_TABS)[number];

/**
 * Активная вкладка телефонного обзора живёт в `?tab=`, чтобы перезагрузка и
 * «Назад» не сбрасывали её на состав. `players` — значение по умолчанию и в
 * адресе не пишется.
 */
export function useOverviewTab(
  available: {
    chat: boolean;
    logs: boolean;
  },
  /**
   * Вкладки, которых у этого сервера не будет никогда (логи у внешнего сервера), а не
   * «пока не загрузились права»: такой `?tab=` убирается из адреса, чтобы ссылка не обещала
   * то, чего на экране нет (BUG-11).
   */
  never: { logs?: boolean } = {},
): [OverviewTab, (tab: OverviewTab) => void] {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname() ?? '';
  const raw = params.get('tab');
  const tab: OverviewTab =
    (raw === 'chat' && available.chat) || raw === 'map' || (raw === 'logs' && available.logs)
      ? raw
      : 'players';

  const dropTab = raw === 'logs' && never.logs === true;
  useEffect(() => {
    if (!dropTab) return;
    const query = new URLSearchParams(params.toString());
    query.delete('tab');
    const search = query.toString();
    router.replace(search ? `${pathname}?${search}` : pathname, { scroll: false });
  }, [dropTab, params, pathname, router]);

  function setTab(next: OverviewTab) {
    const query = new URLSearchParams(params.toString());
    if (next === 'players') query.delete('tab');
    else query.set('tab', next);
    const search = query.toString();
    router.replace(search ? `${pathname}?${search}` : pathname, { scroll: false });
  }

  return [tab, setTab];
}
