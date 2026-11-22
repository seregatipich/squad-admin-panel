'use client';

import type { ReactNode } from 'react';
import { Button } from './Button';

/** Слоты панели инструментов. Каждый — готовый узел, примитив его не переводит. */
type ToolbarSlots = {
  search?: ReactNode;
  filters?: ReactNode;
  summary?: ReactNode;
  actions?: ReactNode;
};

/**
 * Сброс — это пара: обработчик и подпись к нему.
 *
 * Два отдельных необязательных пропа разрешили бы кнопку без текста, то есть без доступного имени; тип ловит
 * дефект (как `IconButton.label`).
 */
type ToolbarReset =
  | { onReset: () => void; resetLabel: string }
  | { onReset?: undefined; resetLabel?: undefined };

export type ToolbarProps = ToolbarSlots & ToolbarReset;

/**
 * Панель инструментов над списком: поиск, фильтры, сводка и действия.
 *
 * Порядок слотов одинаков во всех списках — поиск слева, затем фильтры, сброс, сводка и действия справа: оператор
 * ищет элемент управления мышечной памятью. Страницы передают содержимое слотов, но не порядок и не раскладку.
 *
 * Текст приходит только пропсами: примитив не знает про словарь переводов.
 *
 * @param search Поле поиска ({@link SearchField}); занимает всю свободную ширину.
 * @param filters Селекторы и переключатели фильтров, прижаты вправо.
 * @param summary Итог выдачи («найдено 128»); набирается `tabular-nums`,
 *   чтобы число не дёргало соседей при каждом обновлении.
 * @param actions Действия над списком — экспорт, создание записи.
 * @param onReset Сброс фильтров. Кнопка появляется только вместе с ним.
 * @param resetLabel Подпись кнопки сброса; обязательна вместе с `onReset`.
 */
export function Toolbar({ search, filters, summary, actions, onReset, resetLabel }: ToolbarProps) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {/* Гибкая ячейка остаётся в разметке и без поиска: она и прижимает
          остальные слоты вправо, поэтому список без поиска выглядит так же,
          как список с ним. Поиск на телефоне занимает всю строку, а шире 640px
          не уже 16rem: иначе фильтры отнимали у поля всю ширину (BUG-2). */}
      <div
        className={
          search ? 'min-w-0 flex-1 basis-full sm:basis-auto sm:min-w-64' : 'min-w-0 flex-1'
        }
      >
        {search}
      </div>

      {/* `min-w-0 max-w-full`: a filter row wider than the screen (status tabs on a phone)
          scrolls inside its own control instead of widening the page. */}
      {filters && (
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">{filters}</div>
      )}

      {onReset && (
        <Button variant="plain" size="sm" onClick={onReset}>
          {resetLabel}
        </Button>
      )}

      {summary && <div className="text-xs tabular-nums text-ink-3">{summary}</div>}

      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}
