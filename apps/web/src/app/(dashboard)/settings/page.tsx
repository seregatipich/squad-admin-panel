'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Card, EmptyState, PageHeader, SearchField, Skeleton } from '@/components/ui';
import { ChevronRightIcon } from '@/components/ui/icons';
import { navPageIcon } from '@/components/ui/nav-icons';
import { useMe } from '@/lib/me-context';
import { type NavItem, SETTINGS_COLUMNS } from '@/lib/nav';

type HubPage = NavItem & { href: string };

/** Сравнение без регистра и «ё»: «флаги» находит «Флаги чата», «ещё» — «еще». */
const fold = (text: string) => text.toLocaleLowerCase('ru').replaceAll('ё', 'е');

/** Страница подходит под запрос, если он есть в названии или подсказке. */
function matches(page: HubPage, query: string): boolean {
  if (!query) return true;
  return fold(`${page.label} ${page.hint ?? ''}`).includes(fold(query));
}

/** Клавиша `/` вне поля ввода ставит курсор в поиск настроек (спека §2.G). */
function useSlashFocus(container: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      const input = container.current?.querySelector('input');
      if (!input) return;
      event.preventDefault();
      input.focus();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [container]);
}

/**
 * Хаб настроек (спека §2.G, макеты settings-hub-desktop.png и settings-mobile.png): поиск
 * «Найти настройку» по названию и подсказке и карточки групп Панель · Модерация · Игра ·
 * Автоматика — на desktop сеткой 2×2, на телефоне списком. Строка: значок · название ·
 * подсказка · ›. Права те же, что у меню (`permission` — ключ из `GET /api/v1/me`);
 * недоступная страница не показывается. Группы читаются из `lib/nav.ts`, как и у левого
 * навигатора настроек.
 */
export default function SettingsIndexPage() {
  const { me } = useMe();
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLDivElement>(null);
  useSlashFocus(searchRef);

  const visibleColumns = me
    ? SETTINGS_COLUMNS.map((column) => ({
        label: column.label,
        pages: (column.children ?? []).filter(
          (page): page is HubPage =>
            page.href !== undefined &&
            (!page.permission || me.permissions.includes(page.permission)),
        ),
      })).filter((column) => column.pages.length > 0)
    : [];
  const shownColumns = visibleColumns
    .map((column) => ({ ...column, pages: column.pages.filter((page) => matches(page, query)) }))
    .filter((column) => column.pages.length > 0);

  return (
    <>
      <PageHeader title="Настройки" subtitle="Панель, модерация, игра, автоматика и интеграции." />

      <div ref={searchRef} className="min-w-0 max-w-md">
        <SearchField
          value={query}
          onCommit={(next) => setQuery(next.trim())}
          delay={0}
          label="Найти настройку"
          placeholder="Поиск: бан, discord, сезон…"
          clearLabel="Очистить поиск настроек"
          hotkey="/"
        />
      </div>

      {me === null ? (
        <Skeleton variant="card" count={4} label="Загрузка списка настроек" />
      ) : shownColumns.length === 0 ? (
        <EmptyState
          variant="filtered"
          title="Ничего не нашлось"
          description="Ни одна настройка не подходит под запрос."
        />
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-2">
          {shownColumns.map((column) => (
            <Card key={column.label} as="section" padding="none">
              <div className="flex items-baseline gap-2 border-b border-line px-4 py-3">
                <h2 className="text-[13px] font-medium text-ink">{column.label}</h2>
                <span className="font-mono text-2xs text-ink-4">{column.pages.length}</span>
              </div>
              <ul>
                {column.pages.map((page) => (
                  <li key={page.href} className="border-t border-line first:border-t-0">
                    <Link
                      href={page.href}
                      className="flex min-h-14 items-center gap-3 px-4 py-2.5 no-underline transition-colors duration-150 hover:bg-raised/40"
                    >
                      <span
                        aria-hidden="true"
                        className="flex size-8 shrink-0 items-center justify-center rounded-md border border-line bg-raised text-ink-2"
                      >
                        {navPageIcon(page.href, 'size-4', false)}
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="text-[13px] font-medium text-ink">{page.label}</span>
                        {page.hint ? (
                          <span className="text-xs text-ink-3 max-sm:truncate max-sm:text-2xs">
                            {page.hint}
                          </span>
                        ) : null}
                      </span>
                      <ChevronRightIcon className="size-4 shrink-0 text-ink-4" />
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
