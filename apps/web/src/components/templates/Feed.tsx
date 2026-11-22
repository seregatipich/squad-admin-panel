'use client';

import type { ReactNode } from 'react';
import { CogIcon } from '@/components/ui/icons';
import { INTL_LOCALE } from '@/i18n/config';

/**
 * Шаблон «Лента» (спека §1.9, макеты chat-desktop.png, notes-desktop.png, audit-desktop.png,
 * notes-audit-mobile.png): одна `Card` без внутренних карточек, записи разбиты по дням строкой
 * «СЕГОДНЯ · 22 НОЯБРЯ» с линией до края. Текст приходит пропсами.
 */

const DAY_MONTH = new Intl.DateTimeFormat(INTL_LOCALE, { day: 'numeric', month: 'long' });
const DAY_MONTH_YEAR = new Intl.DateTimeFormat(INTL_LOCALE, {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});

/** Календарный день записи в поясе браузера: `2026-11-22`. */
export function feedDayKey(value: string | Date): string {
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return '';
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Подпись разделителя дня: «Сегодня · 22 ноября», «Вчера · 21 ноября», «20 ноября», «3 мая 2025». */
export function feedDayLabel(value: string | Date, now: Date = new Date()): string {
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return 'Без даты';
  const key = feedDayKey(date);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (key === feedDayKey(now)) return `Сегодня · ${DAY_MONTH.format(date)}`;
  if (key === feedDayKey(yesterday)) return `Вчера · ${DAY_MONTH.format(date)}`;
  return date.getFullYear() === now.getFullYear()
    ? DAY_MONTH.format(date)
    : DAY_MONTH_YEAR.format(date);
}

export interface FeedDayGroup<T> {
  key: string;
  label: string;
  items: T[];
}

/** Разбивает уже упорядоченные записи на подряд идущие дни; порядок записей не меняется. */
export function groupByDay<T>(
  items: readonly T[],
  getTime: (item: T) => string,
  now: Date = new Date(),
): FeedDayGroup<T>[] {
  const groups: FeedDayGroup<T>[] = [];
  for (const item of items) {
    const key = feedDayKey(getTime(item));
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(item);
    else groups.push({ key, label: feedDayLabel(getTime(item), now), items: [item] });
  }
  return groups;
}

/** Контейнер ленты: одна карточка, подвал (подгрузка, «больше нет») — ниже записей. */
export function FeedCard({
  label,
  children,
  footer,
}: {
  label: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <section
      aria-label={label}
      data-slot="feed"
      className="overflow-hidden rounded-card border border-line bg-surface"
    >
      {children}
      {footer}
    </section>
  );
}

/** Один день ленты: разделитель и записи этого дня. */
export function FeedDay({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section aria-label={label} data-slot="feed-day">
      <h2
        className="flex items-center gap-3 px-3 pt-3 pb-1.5 text-[11px] font-medium tracking-wider text-ink-4 uppercase after:h-px after:flex-1 after:bg-line sm:px-4"
        suppressHydrationWarning
      >
        {label}
      </h2>
      <ul className="divide-y divide-line">{children}</ul>
    </section>
  );
}

/** Две первые буквы имени без клан-тега и пометки в скобках: «[VDV] Алексей Волк» → «АВ», «Сергей (demo)» → «С». */
export function feedInitials(name: string): string {
  const words = name
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .split(/[\s()_.-]+/)
    .filter((word) => /\p{L}/u.test(word));
  const letters = words.slice(0, 2).map((word) => [...word][0] ?? '');
  return letters.join('').toLocaleUpperCase('ru') || '?';
}

/** Аватар-инициалы 28px автора записи; для панели и автоматики — значок шестерёнки. */
export function FeedAvatar({ name, system = false }: { name: string; system?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`grid size-7 shrink-0 place-items-center border border-line bg-raised font-mono text-[10px] text-ink-2 ${
        system ? 'rounded-md' : 'rounded-full'
      }`}
    >
      {system ? <CogIcon className="size-3.5" /> : feedInitials(name)}
    </span>
  );
}
