'use client';

import type { KeyboardEvent, ReactNode } from 'react';
import { useRef } from 'react';

export type SegmentedControlItem = {
  /** Стабильный идентификатор сегмента; он же приходит в `onChange`. */
  value: string;
  label: ReactNode;
  badge?: ReactNode;
  disabled?: boolean;
};

/**
 * Размер сегмента внутри контейнера: 2px паддинга с каждой стороны дают 32/28px по §6. На тач-экране
 * сегмент — цель касания не ниже 40px (§1.7, ревью W8).
 */
const SEGMENT_SIZE_CLASS = {
  md: 'h-7 px-3 text-xs pointer-coarse:h-10',
  sm: 'h-6 px-2.5 text-2xs pointer-coarse:h-10',
} as const;

/**
 * Ближайший недоступный-пропускающий сосед по кругу.
 *
 * Обход замкнут по модулю длины (требование WAI-ARIA) и останавливается на исходном элементе, поэтому ряд
 * из одних `disabled` не зациклит поиск.
 */
function neighbour(
  items: SegmentedControlItem[],
  from: number,
  delta: 1 | -1,
): SegmentedControlItem | undefined {
  const count = items.length;
  for (let hop = 1; hop <= count; hop += 1) {
    const item = items[(((from + delta * hop) % count) + count) % count];
    if (item && !item.disabled) return item;
  }
  return undefined;
}

/** Первый (`delta = 1`) или последний (`delta = -1`) доступный сегмент — Home/End. */
function edge(items: SegmentedControlItem[], delta: 1 | -1): SegmentedControlItem | undefined {
  const ordered = delta === 1 ? items : [...items].reverse();
  return ordered.find((item) => !item.disabled);
}

/**
 * Сегментированный переключатель состояния — выбор применяется на месте,
 * без перехода по адресу (для подмаршрутов есть `SegmentedNav`).
 *
 * Реализован как `tablist` с roving tabindex: в Tab попадает один сегмент, внутри ряда — стрелки и Home/End;
 * выбор следует за фокусом.
 *
 * @param items Сегменты слева направо; `disabled` пропускается всеми видами навигации.
 * @param value Значение выбранного сегмента.
 * @param onChange Вызывается со значением сегмента, который стал выбранным.
 * @param size Высота ряда: `md` — 32px, `sm` — 28px.
 * @param ariaLabel Название группы для скринридера; текст приходит от вызывающего кода.
 * @param fill Растянуть ряд на всю ширину, сегменты — равными долями (сегменты страницы на
 *   телефоне, срок в листе назначения).
 */
export function SegmentedControl({
  items,
  value,
  onChange,
  size = 'md',
  ariaLabel,
  fill = false,
}: {
  items: SegmentedControlItem[];
  value: string;
  onChange: (value: string) => void;
  size?: 'sm' | 'md';
  ariaLabel: string;
  fill?: boolean;
}) {
  const buttons = useRef(new Map<string, HTMLButtonElement>());

  // Если `value` не совпал ни с одним сегментом, ряд всё равно обязан иметь
  // точку входа с клавиатуры — ею становится первый доступный сегмент.
  const selected = items.some((item) => item.value === value) ? value : edge(items, 1)?.value;

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const current = items.findIndex((item) => item.value === value);
    let next: SegmentedControlItem | undefined;

    switch (event.key) {
      case 'ArrowRight':
        next = neighbour(items, current, 1);
        break;
      case 'ArrowLeft':
        next = neighbour(items, current, -1);
        break;
      case 'Home':
        next = edge(items, 1);
        break;
      case 'End':
        next = edge(items, -1);
        break;
      default:
        return;
    }

    if (!next) return;
    event.preventDefault();
    buttons.current.get(next.value)?.focus();
    if (next.value !== value) onChange(next.value);
  };

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      aria-orientation="horizontal"
      onKeyDown={handleKeyDown}
      // Wider than its container (a phone), the tabs scroll inside themselves instead of
      // widening the page.
      className={`${fill ? 'flex w-full' : 'inline-flex max-w-full'} gap-0.5 overflow-x-auto rounded-ctl bg-raised p-0.5`}
    >
      {items.map((item) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            ref={(node) => {
              if (node) buttons.current.set(item.value, node);
              else buttons.current.delete(item.value);
            }}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={item.value === selected ? 0 : -1}
            disabled={item.disabled}
            onClick={() => onChange(item.value)}
            className={`${fill ? 'flex-1 ' : ''}inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-ctl font-medium transition-colors disabled:cursor-not-allowed disabled:text-ink-4 ${
              SEGMENT_SIZE_CLASS[size]
            } ${active ? 'bg-surface text-ink shadow-[inset_2px_0_0_var(--color-accent)]' : 'text-ink-3 hover:text-ink'}`}
          >
            {item.label}
            {item.badge !== undefined && item.badge !== null && <span>{item.badge}</span>}
          </button>
        );
      })}
    </div>
  );
}
