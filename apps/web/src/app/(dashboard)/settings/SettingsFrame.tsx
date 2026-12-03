'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { type ReactNode, useId } from 'react';
import { Select } from '@/components/ui';
import { navPageIcon } from '@/components/ui/nav-icons';
import { t } from '@/i18n/translate';
import { useMe } from '@/lib/me-context';
import { isNavHrefActive, type NavItem, SETTINGS_COLUMNS, visibleNavItem } from '@/lib/nav';

const HUB = '/settings';

/** Columns the session may open; until `me` arrives, the pages that need no permission. */
function useVisibleColumns(): NavItem[] {
  const { me } = useMe();
  const permissions = me?.permissions ?? [];
  return SETTINGS_COLUMNS.map((column) => visibleNavItem(column, permissions)).filter(
    (column): column is NavItem => column !== null,
  );
}

/** The open settings page: the longest href that owns the path (a group's members page → Группы). */
function currentHref(pathname: string, columns: readonly NavItem[]): string | null {
  let best: string | null = null;
  for (const column of columns) {
    for (const page of column.children ?? []) {
      if (page.href && isNavHrefActive(pathname, page.href)) {
        if (!best || page.href.length > best.length) best = page.href;
      }
    }
  }
  return best;
}

const LINK =
  'flex h-8 items-center gap-2 rounded-md px-2 text-[13px] no-underline transition-colors duration-150';
const LINK_IDLE = 'text-ink-2 hover:bg-raised hover:text-ink';
const LINK_ACTIVE = 'bg-raised text-ink shadow-[inset_2px_0_0_var(--color-accent)]';

/**
 * Left navigator of the settings section (spec 4a, §1.5, mockups settings-hub-desktop.png and
 * settings-registry-sheet-desktop.png): «Все настройки» first, then the Панель · Модерация · Игра ·
 * Автоматика columns from `lib/nav.ts`. Below 1024px it becomes a «Раздел настроек» select.
 */
function SettingsSubnav({ pathname, columns }: { pathname: string; columns: NavItem[] }) {
  const active = currentHref(pathname, columns);
  return (
    <nav aria-label={t('nav.settingsNav')} className="sticky top-[calc(var(--chrome-h,3rem)+1rem)]">
      <Link
        href={HUB}
        aria-current={pathname === HUB ? 'page' : undefined}
        className={`${LINK} ${pathname === HUB ? LINK_ACTIVE : LINK_IDLE}`}
      >
        {navPageIcon(HUB, 'size-4', false)}
        {t('nav.settingsAll')}
      </Link>
      {columns.map((column) => (
        <div key={column.label} className="mt-4">
          <p className="px-2 pb-1 text-[11px] font-medium tracking-wider text-ink-4 uppercase">
            {column.labelKey ? t(column.labelKey) : column.label}
          </p>
          {(column.children ?? []).map((page) => {
            const current = page.href === active;
            return (
              <Link
                key={page.href}
                href={page.href ?? HUB}
                aria-current={current ? 'page' : undefined}
                className={`${LINK} ${current ? LINK_ACTIVE : LINK_IDLE}`}
              >
                {page.labelKey ? t(page.labelKey) : page.label}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

function SettingsPicker({ pathname, columns }: { pathname: string; columns: NavItem[] }) {
  const router = useRouter();
  const active = currentHref(pathname, columns) ?? HUB;
  const id = useId();
  return (
    <div className="lg:hidden">
      <label htmlFor={id} className="sr-only">
        {t('nav.settingsPick')}
      </label>
      <Select id={id} value={active} onChange={(event) => router.push(event.target.value)}>
        <option value={HUB}>{t('nav.settingsAll')}</option>
        {columns.map((column) => (
          <optgroup key={column.label} label={column.labelKey ? t(column.labelKey) : column.label}>
            {(column.children ?? []).map((page) => (
              <option key={page.href} value={page.href}>
                {page.labelKey ? t(page.labelKey) : page.label}
              </option>
            ))}
          </optgroup>
        ))}
      </Select>
    </div>
  );
}

/**
 * Frame of every `/settings/*` page: the navigator on the left (200px) and the page at reading
 * width aligned to the left edge after it, so moving between pages does not make the content jump
 * (spec §1.5).
 *
 * @param wide The page keeps its own width instead of the reading one («Аккаунт»: weapon, vehicle
 *   and match tables do not fit 768px), but still gets the navigator and the section picker.
 */
export function SettingsFrame({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  const pathname = usePathname() ?? HUB;
  const columns = useVisibleColumns();
  return (
    <div className="flex w-full max-w-[1600px] items-start gap-8">
      <aside className="hidden w-[200px] shrink-0 lg:block">
        <SettingsSubnav pathname={pathname} columns={columns} />
      </aside>
      {/* The hub holds the 2×2 group cards (mockup settings-hub-desktop.png), wider than the
          reading width of a settings page. */}
      <div
        data-slot="settings-content"
        className={`w-full min-w-0 flex-1 space-y-4 ${pathname === HUB ? 'max-w-5xl' : wide ? '' : 'max-w-3xl'}`}
      >
        {pathname === HUB ? null : <SettingsPicker pathname={pathname} columns={columns} />}
        {children}
      </div>
    </div>
  );
}
