'use client';

import Link from 'next/link';
import { type ReactNode, useState } from 'react';

export interface DockItem {
  id: string;
  icon: ReactNode;
  label: string;
  /** Переход по адресу; без него плитка — кнопка с `onClick`. */
  href?: string;
  onClick?: () => void;
  /** Текущий раздел: плитка подсвечивается акцентом и получает `aria-current`. */
  active?: boolean;
  /** Счётчик в углу плитки, например число жалоб в очереди. */
  badge?: ReactNode;
}

const TILE_BASE =
  'relative flex size-12 items-center justify-center rounded-card border transition-all duration-300 ease-out sm:size-11';
const TILE_IDLE = 'border-line bg-raised/60 text-ink-2 hover:-translate-y-0.5 hover:scale-105';
const TILE_HOVER = '-translate-y-1 scale-110 border-line-2 bg-raised shadow-lg shadow-black/30';
const TILE_ACTIVE = 'border-accent/60 bg-accent/15 text-ink';

function DockTile({
  item,
  hovered,
  onHover,
}: {
  item: DockItem;
  hovered: boolean;
  onHover: (id: string | null) => void;
}) {
  const hoverHandlers = {
    onMouseEnter: () => onHover(item.id),
    onMouseLeave: () => onHover(null),
    onFocus: () => onHover(item.id),
    onBlur: () => onHover(null),
  };
  const className = `${TILE_BASE} ${item.active ? TILE_ACTIVE : hovered ? TILE_HOVER : TILE_IDLE}`;
  const content = (
    <>
      {item.icon}
      {item.badge !== undefined && item.badge !== null ? (
        <span className="absolute -right-1 -top-1">{item.badge}</span>
      ) : null}
    </>
  );

  return (
    <li className="relative">
      {item.href ? (
        <Link
          href={item.href}
          aria-label={item.label}
          aria-current={item.active ? 'page' : undefined}
          className={`${className} no-underline`}
          {...hoverHandlers}
        >
          {content}
        </Link>
      ) : (
        <button
          type="button"
          aria-label={item.label}
          onClick={item.onClick}
          className={className}
          {...hoverHandlers}
        >
          {content}
        </button>
      )}

      {/* Подпись: на экранах с мышью всплывает над плиткой. Пальцем её не
          вызвать, поэтому имя продублировано в aria-label. */}
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute -top-10 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-ctl border border-line-2 bg-surface px-2.5 py-1 text-xs text-ink shadow-md transition-all duration-200 ${
          hovered ? 'translate-y-0 opacity-100' : 'translate-y-1 opacity-0'
        }`}
      >
        {item.label}
      </span>
    </li>
  );
}

/**
 * Плавающая панель быстрых переходов в духе док-станции: стеклянный
 * контейнер, плитки с подъёмом и увеличением под курсором, подпись над
 * плиткой. Подсветка активного раздела и бейджи делают её рабочей навигацией,
 * а не украшением.
 *
 * Панель прибита к низу экрана по центру и учитывает безопасную зону
 * телефона (`env(safe-area-inset-bottom)`). Страница, где она стоит, обязана
 * оставить внизу место под неё, иначе она закроет последние строки.
 *
 * @param items Плитки слева направо; пустой список — панель не рисуется.
 * @param ariaLabel Название ориентира для программы чтения с экрана.
 * @param className Дополнительные классы внешнего контейнера.
 */
export function MinimalDock({
  items,
  ariaLabel,
  className,
}: {
  items: DockItem[];
  ariaLabel: string;
  className?: string;
}) {
  const [hovered, setHovered] = useState<string | null>(null);

  if (items.length === 0) return null;

  return (
    <nav
      aria-label={ariaLabel}
      className={`pointer-events-none fixed inset-x-0 bottom-0 z-30 flex justify-center px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] ${className ?? ''}`}
    >
      <ul
        className={`pointer-events-auto flex items-end gap-2 rounded-2xl border border-line bg-surface/80 px-3 py-2.5 shadow-2xl shadow-black/40 backdrop-blur-xl transition-transform duration-500 ease-out sm:gap-3 sm:px-5 sm:py-3 ${
          hovered ? 'sm:scale-105' : ''
        }`}
      >
        {items.map((item) => (
          <DockTile key={item.id} item={item} hovered={hovered === item.id} onHover={setHovered} />
        ))}
      </ul>
    </nav>
  );
}
