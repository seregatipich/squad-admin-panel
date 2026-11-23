'use client';

import { type ReactNode, useId, useState } from 'react';

/**
 * Подзаголовок шапки в одну строку + ⓘ (§1.2, макет шапки): суть видна сразу, пояснение
 * раскрывается по кнопке под строкой. Кнопка, а не `title`: подсказка по наведению недоступна
 * на таче и с клавиатуры.
 */
export function PageHeaderSubtitle({
  subtitle,
  details,
}: {
  subtitle: ReactNode;
  details: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="text-xs text-ink-3">
      <p className="flex items-center gap-1">
        <span className="min-w-0">{subtitle}</span>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          aria-label="Подробнее"
          onClick={() => setOpen((value) => !value)}
          className="grid size-5 shrink-0 place-items-center rounded-full text-ink-3 transition-colors hover:bg-raised hover:text-ink pointer-coarse:size-10"
        >
          <span aria-hidden>ⓘ</span>
        </button>
      </p>
      <p id={id} hidden={!open} className="mt-1 max-w-prose">
        {details}
      </p>
    </div>
  );
}
