import type { ReactNode } from 'react';

/**
 * Допустимые ширины содержимого страницы (раздел 3 дизайн-системы).
 *
 * Классы перечислены целиком, а не собираются из фрагментов: сканер исходников
 * Tailwind 4 видит только литеральные строки.
 */
const WIDTH_CLASS = {
  full: 'max-w-[1600px]',
  wide: 'mx-auto max-w-6xl',
  reading: 'mx-auto max-w-3xl',
  form: 'mx-auto max-w-xl',
} as const;

export type PageWidth = keyof typeof WIDTH_CLASS;

/**
 * Каркас содержимого страницы: ширина и вертикальный ритм между крупными блоками.
 *
 * Единственный способ задавать ширину страницы: она выбирает один из четырёх `width`, но не ставит свои
 * `max-w-*`. Вертикальные поля задаёт `<main>` в layout, контейнер их не даёт и не принимает.
 *
 * Вариант `full` не центрируется здесь — это делает layout.
 *
 * @param width Ширина содержимого; по умолчанию `full` (таблицы, дашборды).
 * @param className Дополнительные классы блока — не для ширины и не для полей.
 * @param children Крупные блоки страницы, разделённые `space-y-4` (16px).
 */
export function PageContainer({
  width = 'full',
  className,
  children,
}: {
  width?: PageWidth;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={`w-full space-y-4 ${WIDTH_CLASS[width]}${className ? ` ${className}` : ''}`}>
      {children}
    </div>
  );
}
