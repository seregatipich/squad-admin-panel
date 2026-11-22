'use client';

import { X } from 'lucide-react';
import type { ReactNode } from 'react';

/**
 * Плавающая панель массовых действий — шаблон «Список / таблица» (спека редизайна §1.3).
 *
 * Появляется, только пока что-то выбрано, и висит над низом экрана по центру, не сдвигая
 * таблицу. Новых массовых действий шаблон не добавляет: в `children` идут те, что уже есть
 * у экрана (например, `BulkModerationModal` у игроков).
 *
 * @param count Сколько записей выбрано; при 0 панели нет.
 * @param countLabel Подпись счётчика, например «3 выбрано».
 * @param onClear Снять выделение.
 * @param clearLabel Доступное имя кнопки ✕.
 * @param children Кнопки действий.
 */
export function BulkActionsBar({
  count,
  countLabel,
  onClear,
  clearLabel,
  children,
}: {
  count: number;
  countLabel: string;
  onClear: () => void;
  clearLabel: string;
  children: ReactNode;
}) {
  if (count <= 0) return null;
  return (
    <section
      aria-label={countLabel}
      className="fixed inset-x-3 bottom-[calc(var(--bottom-nav-h,0px)+env(safe-area-inset-bottom)+0.75rem)] z-40 mx-auto flex max-w-max flex-wrap items-center gap-2 rounded-card border border-line-2 bg-raised px-3 py-2 shadow-lg"
    >
      <span className="pr-1 text-xs font-medium text-ink tabular-nums">{countLabel}</span>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
      <button
        type="button"
        aria-label={clearLabel}
        title={clearLabel}
        onClick={onClear}
        className="grid size-7 place-items-center rounded-ctl text-ink-3 hover:bg-surface hover:text-ink pointer-coarse:size-10"
      >
        <X aria-hidden="true" className="size-3.5" />
      </button>
    </section>
  );
}
