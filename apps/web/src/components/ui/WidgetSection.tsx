'use client';

import { type ReactNode, useEffect, useId, useState } from 'react';
import { ChevronDownIcon, ChevronRightIcon } from './icons';

/** Префикс ключа localStorage: состояние панелей хранится у оператора, не на сервере. */
const STORAGE_PREFIX = 'sq-widget:';

function readCollapsed(id: string): boolean {
  try {
    return localStorage.getItem(`${STORAGE_PREFIX}${id}`) === '0';
  } catch {
    return false;
  }
}

/**
 * Сворачиваемая секция экрана: заголовок-полоска сверху, содержимое под ней.
 *
 * Часть кастомизации операторской панели: виджеты, которые сейчас не нужны
 * (логи, служебные адреса, чат), складываются одним кликом в тонкую строку.
 * Состояние переживает перезагрузку страницы — пишется в localStorage под
 * уникальный `id`, поэтому у каждого экрана свой набор открытых панелей.
 * Начальное состояние всегда «открыто»: рендер без localStorage (SSR, первый
 * заход) не прячет контент, а после монтирования читается сохранённое.
 */
export function WidgetSection({
  id,
  title,
  children,
}: {
  /** Уникальный ключ панели на странице — под него пишется localStorage. */
  id: string;
  /** Подпись на полоске; без неё свёрнутая панель неопознаваема. */
  title: string;
  children: ReactNode;
}) {
  const headingId = useId();
  // null до монтирования: совпадает с SSR-выводом «открыто», потом читаем
  // localStorage — гидрации не противоречит (паттерн «первый рендер default»).
  const [collapsed, setCollapsed] = useState<boolean | null>(null);
  const open = collapsed !== true;

  useEffect(() => {
    setCollapsed(readCollapsed(id));
  }, [id]);

  const toggle = () => {
    setCollapsed((current) => {
      const next = !(current === true);
      try {
        localStorage.setItem(`${STORAGE_PREFIX}${id}`, next ? '1' : '0');
      } catch {
        // Приватный режим: сворачивание работает до перезагрузки.
      }
      return next;
    });
  };

  return (
    <section aria-labelledby={headingId}>
      <button
        type="button"
        id={headingId}
        aria-expanded={open}
        onClick={toggle}
        title={open ? 'Свернуть виджет' : 'Развернуть виджет'}
        className="flex w-full items-center gap-1.5 rounded-ctl px-2 py-1 text-2xs font-medium uppercase tracking-[0.08em] text-ink-3 transition-colors hover:bg-raised/60 hover:text-ink-2"
      >
        {open ? <ChevronDownIcon className="size-3" /> : <ChevronRightIcon className="size-3" />}
        {title}
      </button>
      {open ? <div className="mt-1 min-w-0">{children}</div> : null}
    </section>
  );
}
