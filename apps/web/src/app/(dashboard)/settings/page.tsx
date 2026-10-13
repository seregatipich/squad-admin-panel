'use client';

import { GroupedList, GroupedRow, PageHeader, Skeleton } from '@/components/ui';
import { useMe } from '@/lib/me-context';
import { NAV_GROUPS, type NavItem } from '@/lib/nav';

/**
 * Колонки раздела «Настройки» как в верхней панели. Дерево читается из `lib/nav.ts` и не копируется сюда,
 * чтобы новая страница меню сразу появлялась и на витрине.
 */
const SETTINGS_COLUMNS: NavItem[] =
  NAV_GROUPS.find((group) => group.labelKey === 'nav.group.settings')?.items ?? [];

/**
 * Витрина раздела настроек: собственный экран для `/settings` и место, куда возвращает `PageHeader backHref`.
 * Права те же, что у меню (`permission` — ключ из `GET /api/v1/me`); недоступная страница не показывается.
 * Ни один пункт не зависит от модуля экономики, поэтому фильтр по `requiresEconomy` не нужен.
 */
export default function SettingsIndexPage() {
  const { me } = useMe();

  const visibleColumns = me
    ? SETTINGS_COLUMNS.map((column) => ({
        label: column.label,
        pages: (column.children ?? []).filter(
          (page): page is NavItem & { href: string } =>
            page.href !== undefined &&
            (!page.permission || me.permissions.includes(page.permission)),
        ),
      })).filter((column) => column.pages.length > 0)
    : [];

  return (
    <>
      <PageHeader
        title="Настройки"
        subtitle="Панель, модерация, игровые правила, автоматика и интеграции."
      />

      {me === null ? (
        <Skeleton variant="card" count={4} label="Загрузка списка настроек" />
      ) : (
        visibleColumns.map((column) => (
          <GroupedList key={column.label} title={column.label}>
            {column.pages.map((page) => (
              <GroupedRow
                key={page.href}
                href={page.href}
                label={page.label}
                description={page.hint}
              />
            ))}
          </GroupedList>
        ))
      )}
    </>
  );
}
