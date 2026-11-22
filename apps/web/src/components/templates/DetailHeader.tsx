import Link from 'next/link';
import type { ReactNode } from 'react';
import { ChevronLeftIcon } from '@/components/ui/icons';

/**
 * Шапка детальной страницы — шаблон «Детальная страница» (спека редизайна §1.4).
 *
 * Идентичность слева (аватар, имя, бейджи-статусы, мета-строка mono), действия справа: одно
 * основное, 2–3 вторичных, остальное в «⋯». Стрелка ← только у вложенных страниц. Под шапкой —
 * необязательная «живая» полоса и вкладки (`children`). На телефоне действия переносятся под
 * имя горизонтальным рядом.
 *
 * @param title Имя сущности — заголовок страницы (h1).
 * @param backHref Родительский список; задаётся только у вложенных страниц.
 * @param backLabel Доступное имя стрелки, например «К списку игроков».
 * @param avatar Аватар или значок сущности.
 * @param badges Статусы рядом с именем.
 * @param description Одна строка о сущности обычным шрифтом (режим, назначение записи).
 * @param meta Мета-строка: ID, даты, счётчики.
 * @param actions Кнопки действий.
 * @param children Полоса состояния и вкладки под шапкой.
 */
export function DetailHeader({
  title,
  backHref,
  backLabel,
  avatar,
  badges,
  description,
  meta,
  actions,
  children,
}: {
  title: ReactNode;
  backHref?: string;
  backLabel?: string;
  avatar?: ReactNode;
  badges?: ReactNode;
  description?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="space-y-4">
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          {backHref && (
            <Link
              href={backHref}
              aria-label={backLabel}
              title={backLabel}
              className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-ctl text-ink-3 no-underline hover:bg-raised hover:text-ink pointer-coarse:size-10"
            >
              <ChevronLeftIcon className="size-4" />
            </Link>
          )}
          {avatar && <div className="shrink-0">{avatar}</div>}
          <div className="min-w-0">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h1 className="truncate text-lg font-semibold text-ink">{title}</h1>
              {badges}
            </div>
            {description && <p className="mt-0.5 text-[13px] text-ink-2">{description}</p>}
            {meta && (
              <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 font-mono text-xs text-ink-3">
                {meta}
              </div>
            )}
          </div>
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </header>
  );
}
