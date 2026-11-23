import Link from 'next/link';
import type { ReactNode } from 'react';
import { PageHeaderSubtitle } from './PageHeaderSubtitle';

type Breadcrumb = {
  label: string;
  /** Без `href` крошка остаётся текстом — так помечают недостижимый уровень. */
  href?: string;
};

/**
 * Стрелке «назад» нужно доступное имя, а текст живёт в словаре страницы: `backLabel` обязателен ровно
 * тогда, когда задан `backHref` (проверяет компилятор).
 */
type BackLink =
  | { backHref: string; backLabel: string }
  | { backHref?: undefined; backLabel?: undefined };

type PageHeaderTitle =
  | { title: ReactNode; hideTitle?: false }
  | { title?: ReactNode; hideTitle: true };

export type PageHeaderProps = BackLink &
  PageHeaderTitle & {
    subtitle?: ReactNode;
    /** Пояснение к подзаголовку: подзаголовок остаётся в одну строку, это — под ⓘ (§1.2). */
    subtitleDetails?: ReactNode;
    breadcrumbs?: Breadcrumb[];
    /** Доступное имя ориентира с крошками; без него landmark безымянен. */
    breadcrumbsLabel?: string;
    /** Индикатор живости или бейдж состояния — справа от заголовка. */
    status?: ReactNode;
    /** Действия страницы — правый край ряда с заголовком. */
    actions?: ReactNode;
    /** Мелкие метаданные под заголовком: идентификатор, аптайм и подобное. */
    meta?: ReactNode;
  };

/**
 * Шапка страницы: крошки, заголовок, состояние, действия и метаданные.
 *
 * Ровно один `<h1>` на страницу: вложенные блоки заводят свои `<h2>`/`<h3>`; второй `PageHeader` — дефект.
 * Тексты (включая `backLabel` и `breadcrumbsLabel`) приходят пропсами.
 */
export function PageHeader({
  title,
  hideTitle,
  subtitle,
  subtitleDetails,
  backHref,
  backLabel,
  breadcrumbs,
  breadcrumbsLabel,
  status,
  actions,
  meta,
}: PageHeaderProps) {
  const showTitle = !hideTitle && title !== undefined && title !== null && title !== '';
  const hasLead =
    showTitle || Boolean(backHref) || Boolean(status) || Boolean(subtitle) || Boolean(meta);

  return (
    <header className="space-y-2">
      {breadcrumbs && breadcrumbs.length > 0 && (
        <nav aria-label={breadcrumbsLabel}>
          <ol className="flex flex-wrap items-center gap-1 text-xs text-ink-3">
            {breadcrumbs.map((crumb, index) => {
              const isLast = index === breadcrumbs.length - 1;
              return (
                <li key={crumb.href ?? crumb.label} className="flex items-center gap-1">
                  {index > 0 && (
                    <span aria-hidden className="text-ink-4">
                      /
                    </span>
                  )}
                  {crumb.href ? (
                    <Link
                      href={crumb.href}
                      aria-current={isLast ? 'page' : undefined}
                      className="text-ink-3 no-underline transition-colors hover:text-ink"
                    >
                      {crumb.label}
                    </Link>
                  ) : (
                    <span aria-current={isLast ? 'page' : undefined}>{crumb.label}</span>
                  )}
                </li>
              );
            })}
          </ol>
        </nav>
      )}

      <div
        className={
          hasLead
            ? 'flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4'
            : 'flex flex-wrap items-center justify-end gap-2'
        }
      >
        {hasLead ? (
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              {backHref && (
                <Link
                  href={backHref}
                  aria-label={backLabel}
                  className="grid h-7 w-7 shrink-0 place-items-center rounded-ctl text-ink-2 no-underline transition-colors hover:bg-raised hover:text-ink pointer-coarse:size-10"
                >
                  <span aria-hidden>←</span>
                </Link>
              )}
              {showTitle ? (
                <h1 className="min-w-0 break-words text-[18px] font-medium tracking-[-0.01em] text-ink">
                  {title}
                </h1>
              ) : null}
              {status}
            </div>
            {subtitle && subtitleDetails ? (
              <PageHeaderSubtitle subtitle={subtitle} details={subtitleDetails} />
            ) : subtitle ? (
              <p className="text-xs text-ink-3">{subtitle}</p>
            ) : null}
            {meta && (
              <div className="flex flex-wrap items-center gap-2 text-2xs text-ink-3">{meta}</div>
            )}
          </div>
        ) : null}
        {actions ? (
          <div className="flex flex-wrap items-center gap-2 sm:shrink-0 sm:justify-end">
            {actions}
          </div>
        ) : null}
      </div>
    </header>
  );
}
