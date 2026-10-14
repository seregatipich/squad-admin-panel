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
 */
export function ToastRegion({ children }: { children: ReactNode }) {
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex flex-col items-end gap-2 px-4"
    >
      {children}
    </div>
  );
}
