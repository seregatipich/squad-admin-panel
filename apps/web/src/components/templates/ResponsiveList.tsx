'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { useMediaQuery } from '@/lib/use-media-query';

/** Ширина, с которой таблица остаётся таблицей (спека редизайна §1.3, §1.7). */
const TABLET_UP = '(min-width: 768px)';

/**
 * Таблица на md и шире, список карточек ниже — шаблон «Список / таблица» (спека редизайна §1.3).
 *
 * Рисуется только одна из двух раскладок (а не обе с `hidden`): строки не строятся дважды, и
 * в дереве доступности нет дублей. Без `window` (SSR, тесты без matchMedia) — таблица.
 *
 * @param table Таблица целиком, как её рисует экран сейчас.
 * @param items Записи для мобильного списка.
 * @param getKey Ключ записи.
 * @param renderCard Карточка записи — обычно {@link ListCard}.
 * @param label Доступное имя мобильного списка (то же, что у таблицы).
 * @param framed Своя рамка у списка; `false`, когда список уже лежит в `Card`.
 */
export function ResponsiveList<T>({
  table,
  items,
  getKey,
  renderCard,
  label,
  framed = true,
}: {
  table: ReactNode;
  items: readonly T[];
  getKey: (item: T) => string;
  renderCard: (item: T) => ReactNode;
  label: string;
  framed?: boolean;
}) {
  const wide = useMediaQuery(TABLET_UP, true);
  if (wide) return <>{table}</>;
  return (
    <ul
      aria-label={label}
      className={`divide-y divide-line ${framed ? 'rounded-card border border-line bg-surface' : ''}`}
    >
      {items.map((item) => (
        <li key={getKey(item)}>{renderCard(item)}</li>
      ))}
    </ul>
  );
}

/**
 * Карточка записи в мобильном списке (спека §1.3): строка 1 — сущность и статус, строка 2 —
 * 2–3 ключевых значения моноширинным `ink-3`, справа «⋯».
 *
 * @param title Сущность: ник, название.
 * @param href Куда ведёт сущность; без него заголовок — просто текст.
 * @param status Статус рядом с заголовком (точка с подписью, бейдж).
 * @param meta Ключевые значения второй строкой.
 * @param actions Обычно {@link RowActions}.
 * @param leading Чекбокс выбора или аватар слева.
 * @param subtitle Строка под заголовком — ID игрока ({@link PlayerIdLine}), §1.3 mobile: ник, под ним ID, ниже 2–3 значения.
 */
export function ListCard({
  title,
  href,
  status,
  subtitle,
  meta,
  actions,
  leading,
}: {
  title: ReactNode;
  href?: string;
  status?: ReactNode;
  subtitle?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  leading?: ReactNode;
}) {
  return (
    // Ссылка растянута на всю карточку (`after:inset-0`): на телефоне открывает тап в любом месте,
    // а не только по нику (§1.7, ≥40px). Чекбокс, ⋯ и строка ID лежат над ней (`relative z-10`).
    <div className="relative flex min-h-14 items-center gap-3 px-3 py-2.5">
      {leading && <div className="relative z-10 shrink-0">{leading}</div>}
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          {href ? (
            <Link
              href={href}
              className="truncate text-[13px] font-medium text-ink no-underline after:absolute after:inset-0 after:content-[''] hover:text-accent"
            >
              {title}
            </Link>
          ) : (
            <span className="truncate text-[13px] font-medium text-ink">{title}</span>
          )}
          {status && <span className="shrink-0">{status}</span>}
        </div>
        {subtitle && (
          <div data-slot="list-card-subtitle" className="relative z-10 mt-0.5 min-w-0">
            {subtitle}
          </div>
        )}
        {meta && (
          <div className="mt-0.5 flex min-w-0 flex-wrap gap-x-3 font-mono text-[11px] text-ink-3">
            {meta}
          </div>
        )}
      </div>
      {actions && <div className="relative z-10 shrink-0">{actions}</div>}
    </div>
  );
}
