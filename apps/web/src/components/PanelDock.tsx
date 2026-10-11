'use client';

import { usePathname } from 'next/navigation';
import { MinimalDock } from '@/components/ui/minimal-dock';
import { navPageIcon } from '@/components/ui/nav-icons';
import { useTranslator } from '@/i18n/LocaleProvider';
import { flattenNavItems, isNavHrefActive, NAV_GROUPS } from '@/lib/nav';

/** Разделы, которые нужны под рукой чаще всего; порядок — порядок плиток. */
const DOCK_HREFS = ['/dashboard', '/servers', '/all-players', '/reports', '/chat'] as const;

/**
 * Док быстрых переходов внизу экрана: на телефоне это нижняя навигация
 * большого пальца, на десктопе — плавающая панель. Пункты берутся из того же
 * дерева `NAV_GROUPS`, что и верхняя панель, поэтому подписи, права и
 * значки не расходятся: раздел без права у пользователя в доке не появится.
 *
 * @param permissions Панельные ключи из `GET /api/v1/me`.
 * @param economyEnabled Пункты с `requiresEconomy` скрыты, пока флаг выключен.
 */
export function PanelDock({
  permissions,
  economyEnabled = false,
}: {
  permissions: string[];
  economyEnabled?: boolean;
}) {
  const pathname = usePathname() ?? '';
  const t = useTranslator();

  const pages = flattenNavItems(NAV_GROUPS);
  const items = DOCK_HREFS.flatMap((href) => {
    const page = pages.find((entry) => entry.href === href);
    if (!page) return [];
    if (page.permission && !permissions.includes(page.permission)) return [];
    if (page.requiresEconomy && !economyEnabled) return [];
    return [
      {
        id: href,
        href,
        label: page.labelKey ? t(page.labelKey) : page.label,
        icon: navPageIcon(href, 'size-5'),
        active: isNavHrefActive(pathname, href),
      },
    ];
  });

  return <MinimalDock items={items} ariaLabel={t('nav.dockNav')} />;
}
