import type { ReactNode } from 'react';

/**
 * Общая область всплывающих уведомлений — нижний правый угол окна.
 *
 * Позицию знает только область: уведомления внутри неё — обычные блоки в колонке и укладываются стопкой сами.
 *
 * Область — постоянный контейнер `aria-live="polite"`: он есть в разметке ещё
 * до первого уведомления, поэтому программа чтения с экрана объявляет
 * появившиеся в нём сообщения (WCAG 4.1.3).
 *
 * Область не перехватывает указатель (`pointer-events-none`), иначе невидимая
 * колонка накрыла бы правый край страницы; каждое уведомление возвращает
 * перехват себе через `pointer-events-auto`.
 *
 * Над нижней навигацией телефона область поднимается на её высоту и безопасную зону: `--toast-offset`
 * объявлен в `globals.css`, пока в документе есть `[data-slot="bottom-nav"]` (§3.3, ревью W13).
 */
export function ToastRegion({ children }: { children: ReactNode }) {
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-[calc(var(--toast-offset,0px)+1rem)] z-50 flex flex-col items-end gap-2 px-4"
    >
      {children}
    </div>
  );
}
