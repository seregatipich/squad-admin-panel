'use client';

import Link from 'next/link';
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  ReactNode,
} from 'react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDownIcon } from './icons';

type MenuLinkItem = {
  kind: 'link';
  href: string;
  label: ReactNode;
  hint?: ReactNode;
  badge?: ReactNode;
  /** Значок слева от подписи; декоративный, имя пункта остаётся в `label`. */
  icon?: ReactNode;
  /** Пункт описывает текущую страницу: подсветка плюс `aria-current="page"`. */
  active?: boolean;
};

type MenuActionItem = {
  kind: 'action';
  label: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
  onSelect: () => void;
  /** `destructive` — только необратимое разрушающее действие (§5 дизайн-системы). */
  tone?: 'default' | 'destructive';
  disabled?: boolean;
};

export type MenuItem =
  | MenuLinkItem
  | MenuActionItem
  | { kind: 'separator' }
  /** Одна вложенность и без подменю: группа — это колонка внутри той же панели. */
  | { kind: 'group'; label: string; items: MenuItem[] };

export type MenuTrigger = {
  label: ReactNode;
  badge?: ReactNode;
  /** Значок слева от подписи кнопки. */
  icon?: ReactNode;
  /** Обязателен, когда `label` — значок: иначе у кнопки нет доступного имени. */
  ariaLabel?: string;
  /** Меню владеет текущей страницей: раздел остаётся текущим и после закрытия меню. */
  active?: boolean;
  /**
   * Заменяет полосное оформление бара: триггер рисуется обычной кнопкой с этим классом и без шеврона.
   * Так меню прикрепляется к тексту внутри строки (ник игрока), а не к панели навигации.
   */
  className?: string;
  /** Применяется вместе с `className` (например, цвет роли в имени). */
  style?: CSSProperties;
  title?: string;
  onPointerEnter?: () => void;
  onFocus?: () => void;
  /** Заменяет переключение меню по клику (ник в ростере открывает карточку). */
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onContextMenu?: (event: React.MouseEvent<HTMLButtonElement>) => void;
};

/** Разложенное дерево: у каждого выбираемого пункта — его место в порядке обхода. */
type MenuEntry =
  | { kind: 'separator'; key: string }
  | { kind: 'group'; key: string; label: string; entries: MenuEntry[] }
  | { kind: 'command'; key: string; index: number | null; item: MenuLinkItem | MenuActionItem };

/**
 * Нумерует пункты в порядке обхода клавиатурой.
 *
 * Номер получают только доступные пункты: разделители, заголовки групп и `disabled` выпадают из навигации сами.
 */
function buildEntries(items: MenuItem[], counter: { next: number }, prefix: string): MenuEntry[] {
  return items.map((item, position) => {
    const key = `${prefix}${position}`;
    if (item.kind === 'separator') return { kind: 'separator', key };
    if (item.kind === 'group') {
      return {
        kind: 'group',
        key,
        label: item.label,
        entries: buildEntries(item.items, counter, `${key}-`),
      };
    }
    if (item.kind === 'action' && item.disabled) return { kind: 'command', key, index: null, item };
    const index = counter.next;
    counter.next += 1;
    return { kind: 'command', key, index, item };
  });
}

const ALIGN_CLASS = {
  start: 'left-0',
  end: 'right-0',
} as const;

/** Вторая колонка получает фиксированную ширину: `min-w` панели её бы не расширил. */
const COLUMNS_CLASS = {
  1: '',
  2: 'grid w-[26rem] grid-cols-2 gap-x-1',
} as const;

const ITEM_STATE_CLASS = {
  active: 'bg-accent-dim text-ink shadow-[inset_2px_0_0_var(--color-accent)]',
  default: 'text-ink-2 hover:bg-raised hover:text-ink',
  destructive: 'text-crit-ink hover:bg-raised',
  disabled: 'text-ink-4',
} as const;

const ITEM_BASE_CLASS =
  'block w-full rounded-ctl px-3 py-2 text-left text-sm no-underline transition-colors';

/**
 * Выпадающее меню верхней панели.
 *
 * Триггер — `aria-haspopup="menu"`, панель — `role="menu"` с `role="menuitem"`
 * у каждого пункта, включая ссылки. Клавиатура ведёт себя так, как ждёт
 * WAI-ARIA: открытие по Enter/Space/стрелке вниз ставит фокус на первый пункт,
 * стрелки ходят по кругу, Home/End прыгают на края, буква перемещает на
 * следующий пункт с этой буквы, Escape закрывает и возвращает фокус на триггер.
 * Разделители, заголовки групп и `disabled` в обход не попадают.
 *
 * Меню раскрывается **по клику, а не по наведению**, чтобы курсор, едущий по бару, не закрывал
 * страницу; Tab не запирает фокус, а закрывает меню — меню не диалог.
 *
 * Escape обрабатывается в фазе перехвата и гасится целиком (`stopPropagation`, `preventDefault`):
 * закрывается только меню, а окно вокруг него (карточка игрока, `<dialog>`) остаётся открытым.
 *
 * Состояние `open` живёт снаружи: в баре одновременно раскрыто не больше одного
 * меню, и решает это владелец бара, а не сами меню.
 *
 * @param trigger Подпись кнопки, необязательный счётчик и имя для скринридера.
 * @param items Пункты сверху вниз; `group` разворачивается в колонку с заголовком.
 * @param open Раскрыта ли панель.
 * @param onOpenChange Вызывается с новым состоянием при открытии и любом закрытии.
 * @param align Край триггера, к которому прижата панель.
 * @param columns Число колонок панели: широкое меню раскладывается в две.
 * @param portal Рисовать панель в `document.body` с `position: fixed` от триггера: меню внутри
 *   таблицы или прокручиваемого блока иначе обрезается. Позиция считается при открытии, поэтому
 *   прокрутка и изменение размера окна закрывают меню.
 */
export function Menu({
  trigger,
  items,
  open,
  onOpenChange,
  align = 'start',
  columns = 1,
  portal = false,
}: {
  trigger: MenuTrigger;
  items: MenuItem[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  align?: 'start' | 'end';
  columns?: 1 | 2;
  portal?: boolean;
}) {
  const id = useId();
  const panelId = `${id}-menu`;
  const triggerId = `${id}-trigger`;
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLAnchorElement | HTMLButtonElement | null)[]>([]);
  // Куда встать при открытии: стрелка вверх открывает меню на последнем пункте.
  const pendingFocus = useRef<'first' | 'last'>('first');
  const [activeIndex, setActiveIndex] = useState(-1);
  const [anchor, setAnchor] = useState<CSSProperties | null>(null);

  const counter = { next: 0 };
  const entries = buildEntries(items, counter, '');
  const focusableCount = counter.next;

  // Панель в портале встаёт под триггер до первой отрисовки: этот эффект выполняется до того, как браузер
  // покажет кадр, поэтому положение по умолчанию (угол окна) никто не видит, а фокус на пункт уже ставится.
  useLayoutEffect(() => {
    if (!portal || !open || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const top = rect.bottom + 4;
    setAnchor({
      position: 'fixed',
      top,
      maxHeight: `calc(100vh - ${top}px - 0.5rem)`,
      ...(align === 'end' ? { right: window.innerWidth - rect.right } : { left: rect.left }),
    });
  }, [portal, open, align]);

  useEffect(() => {
    if (!open) {
      setActiveIndex(-1);
      return;
    }
    const target = pendingFocus.current === 'last' ? focusableCount - 1 : 0;
    pendingFocus.current = 'first';
    if (target < 0) return;
    setActiveIndex(target);
    itemRefs.current[target]?.focus();
  }, [open, focusableCount]);

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      onOpenChange(false);
    };
    // Escape слушается на документе в фазе перехвата, а не на панели: закрыть меню обязано и
    // нажатие, сделанное при фокусе на неинтерактивном месте панели, а окно вокруг меню не должно
    // закрыться тем же нажатием.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onOpenChange(false);
      triggerRef.current?.focus();
    };
    // Панель в портале привязана к координатам триггера: прокрутка страницы или смена размера
    // её не двигает, поэтому меню закрывается. Прокрутка самой панели не в счёт.
    const onViewportChange = (event: Event) => {
      if (event.target instanceof Node && panelRef.current?.contains(event.target)) return;
      onOpenChange(false);
    };

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    if (portal) {
      window.addEventListener('resize', onViewportChange);
      window.addEventListener('scroll', onViewportChange, true);
    }
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    };
  }, [open, portal, onOpenChange]);

  const close = (returnFocus: boolean) => {
    onOpenChange(false);
    if (returnFocus) triggerRef.current?.focus();
  };

  const openFrom = (edge: 'first' | 'last') => {
    pendingFocus.current = edge;
    onOpenChange(true);
  };

  const moveTo = (index: number) => {
    if (index < 0 || index >= focusableCount) return;
    setActiveIndex(index);
    itemRefs.current[index]?.focus();
  };

  const step = (delta: 1 | -1) => {
    if (focusableCount === 0) return;
    const from = activeIndex < 0 ? -delta : activeIndex;
    moveTo((((from + delta) % focusableCount) + focusableCount) % focusableCount);
  };

  /**
   * Ищет следующий по кругу пункт, начинающийся с набранной буквы.
   *
   * Сравнение идёт по тексту готового узла, а не по `label`: это `ReactNode` без строкового представления.
   */
  const typeahead = (char: string) => {
    const needle = char.toLowerCase();
    for (let hop = 1; hop <= focusableCount; hop += 1) {
      const index = (activeIndex + hop + focusableCount) % focusableCount;
      const text = itemRefs.current[index]?.textContent ?? '';
      if (text.trim().toLowerCase().startsWith(needle)) {
        moveTo(index);
        return true;
      }
    }
    return false;
  };

  const onTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    switch (event.key) {
      case 'Enter':
      case ' ':
        if (trigger.onClick) return;
        // preventDefault гасит штатную активацию кнопки — иначе следом придёт
        // click и тут же вернёт меню в прежнее состояние.
        event.preventDefault();
        if (open) close(false);
        else openFrom('first');
        return;
      case 'ArrowDown':
        event.preventDefault();
        if (open) moveTo(0);
        else openFrom('first');
        return;
      case 'ArrowUp':
        event.preventDefault();
        if (open) moveTo(focusableCount - 1);
        else openFrom('last');
        return;
      default:
    }
  };

  const onPanelKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        step(1);
        return;
      case 'ArrowUp':
        event.preventDefault();
        step(-1);
        return;
      case 'Home':
        event.preventDefault();
        moveTo(0);
        return;
      case 'End':
        event.preventDefault();
        moveTo(focusableCount - 1);
        return;
      case 'Tab':
        // Без preventDefault: фокус переходит на триггер, и штатный Tab уводит
        // его дальше по странице — ровно то, чего ждут от меню, а не от диалога.
        close(true);
        return;
      case ' ': {
        // Пробел не активирует `<a>` — у ссылок меню это делаем сами.
        const anchor = (event.target as HTMLElement).closest<HTMLAnchorElement>('a');
        if (!anchor) return;
        event.preventDefault();
        anchor.click();
        return;
      }
      default:
    }

    if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) return;
    if (typeahead(event.key)) event.preventDefault();
  };

  const renderEntry = (entry: MenuEntry): ReactNode => {
    if (entry.kind === 'separator') {
      // Нативные `<hr>` и `<fieldset>` вместо `role="separator"` / `role="group"`
      // на `<div>`: роль та же, но она следует из разметки, а не из атрибута.
      return <hr key={entry.key} className="my-1 border-0 border-t border-line" />;
    }

    if (entry.kind === 'group') {
      return (
        <fieldset key={entry.key} aria-label={entry.label} className="min-w-0">
          <p className="px-2 pb-0.5 pt-1.5 text-2xs uppercase tracking-[0.06em] text-ink-3">
            {entry.label}
          </p>
          {entry.entries.map(renderEntry)}
        </fieldset>
      );
    }

    const { index, item } = entry;
    const registerRef = (node: HTMLAnchorElement | HTMLButtonElement | null) => {
      if (index !== null) itemRefs.current[index] = node;
    };
    // Roving tabindex: в порядок обхода Tab попадает ровно один пункт меню.
    const tabIndex = index !== null && index === activeIndex ? 0 : -1;
    const text = (
      <>
        <span className="flex items-center gap-1.5">
          {item.label}
          {item.kind === 'link' && item.badge !== undefined && item.badge !== null && (
            <span>{item.badge}</span>
          )}
        </span>
        {item.hint !== undefined && item.hint !== null && (
          <span className="block text-2xs text-ink-3">{item.hint}</span>
        )}
      </>
    );
    const body = item.icon ? (
      <span className="flex items-start gap-3">
        <span className="mt-0.5 shrink-0">{item.icon}</span>
        <span className="min-w-0 flex-1">{text}</span>
      </span>
    ) : (
      text
    );

    if (item.kind === 'link') {
      return (
        <Link
          key={entry.key}
          ref={registerRef}
          href={item.href}
          role="menuitem"
          tabIndex={tabIndex}
          aria-current={item.active ? 'page' : undefined}
          onClick={() => close(true)}
          className={`${ITEM_BASE_CLASS} ${item.active ? ITEM_STATE_CLASS.active : ITEM_STATE_CLASS.default}`}
        >
          {body}
        </Link>
      );
    }

    const state = item.disabled
      ? ITEM_STATE_CLASS.disabled
      : ITEM_STATE_CLASS[item.tone ?? 'default'];

    return (
      <button
        key={entry.key}
        ref={registerRef}
        type="button"
        role="menuitem"
        tabIndex={tabIndex}
        disabled={item.disabled}
        onClick={() => {
          item.onSelect();
          close(true);
        }}
        className={`${ITEM_BASE_CLASS} disabled:cursor-not-allowed ${state}`}
      >
        {body}
      </button>
    );
  };

  const panel = (
    <div
      ref={panelRef}
      id={panelId}
      role="menu"
      aria-labelledby={triggerId}
      onKeyDown={onPanelKeyDown}
      style={portal ? (anchor ?? { position: 'fixed' }) : undefined}
      className={`z-50 min-w-56 overflow-y-auto overscroll-contain rounded-card border border-line-2 bg-surface p-1 shadow-lg ${
        portal
          ? ''
          : `absolute mt-1 max-h-[calc(100vh-var(--chrome-h)-1.5rem)] ${ALIGN_CLASS[align]}`
      } ${COLUMNS_CLASS[columns]}`}
    >
      {entries.map(renderEntry)}
    </div>
  );

  const isBare = trigger.className !== undefined;

  return (
    <div
      ref={rootRef}
      className={isBare ? 'relative flex min-w-0 max-w-full flex-1' : 'relative inline-block'}
    >
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={trigger.ariaLabel}
        title={trigger.title}
        style={trigger.style}
        onPointerEnter={trigger.onPointerEnter}
        onFocus={trigger.onFocus}
        onContextMenu={trigger.onContextMenu}
        onClick={(event: ReactMouseEvent<HTMLButtonElement>) => {
          if (trigger.onClick) {
            trigger.onClick(event);
            return;
          }
          if (open) close(false);
          else openFrom('first');
        }}
        onKeyDown={onTriggerKeyDown}
        className={
          isBare
            ? trigger.className
            : `flex h-10 items-center gap-1.5 whitespace-nowrap rounded-ctl px-4 text-sm font-medium transition-colors duration-150 ${
                open || trigger.active
                  ? 'bg-raised text-ink'
                  : 'text-ink-2 hover:bg-raised/60 hover:text-ink'
              } ${trigger.active ? 'shadow-[inset_2px_0_0_var(--color-accent)]' : ''}`
        }
      >
        {trigger.icon}
        {trigger.label}
        {trigger.badge !== undefined && trigger.badge !== null && <span>{trigger.badge}</span>}
        {isBare ? null : <ChevronDownIcon className="size-4 text-ink-3" />}
      </button>

      {open && (portal ? createPortal(panel, document.body) : panel)}
    </div>
  );
}
