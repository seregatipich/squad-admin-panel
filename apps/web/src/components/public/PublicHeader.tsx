import Link from 'next/link';
import type { ReactNode } from 'react';
import { MenuIcon } from '@/components/ui';
import { PublicNavLinks } from './PublicNavLinks';

/** Знак «S» и слово Squad — тот же бренд, что в сайдбаре панели. */
export function PublicBrand({ href = '/stats' }: { href?: string }) {
  return (
    <Link
      href={href}
      className="-mx-1 flex h-8 shrink-0 items-center gap-2 rounded-ctl px-1 text-ink no-underline hover:bg-raised pointer-coarse:h-10"
    >
      <span
        aria-hidden="true"
        className="grid size-7 shrink-0 place-items-center rounded-ctl bg-accent text-[11px] font-semibold text-bg"
      >
        S
      </span>
      <span className="text-sm font-semibold tracking-tight">Squad</span>
    </Link>
  );
}

/**
 * Общая шапка публичных страниц (§2.H): бренд, ссылки «Статистика · Кланы · Заявка» и «Войти».
 * На телефоне ссылки уходят в меню под кнопкой ☰. `right` заменяет «Войти» (например, в кабинете
 * игрока — имя и «Выйти»); `links={false}` убирает навигацию по публичным страницам.
 */
export function PublicHeader({
  links = true,
  right,
  subtitle,
  brandHref,
}: {
  links?: boolean;
  right?: ReactNode;
  subtitle?: string;
  brandHref?: string;
}) {
  const action = right ?? (
    <Link
      href="/login"
      className="inline-flex h-8 items-center rounded-ctl border border-line px-3 text-[13px] text-ink no-underline hover:bg-raised pointer-coarse:h-10"
    >
      Войти
    </Link>
  );
  return (
    <header className="border-b border-line bg-surface">
      <div className="mx-auto flex h-12 w-full max-w-5xl items-center gap-4 px-4 max-sm:gap-3 sm:px-6">
        <PublicBrand href={brandHref} />
        {subtitle ? (
          <span className="min-w-0 truncate border-l border-line pl-4 text-[13px] text-ink-3 max-sm:pl-3">
            {subtitle}
          </span>
        ) : null}
        {links ? (
          <nav aria-label="Публичные страницы" className="max-sm:hidden">
            <PublicNavLinks className="flex items-center gap-1" />
          </nav>
        ) : null}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {action}
          {links ? (
            <details className="group relative sm:hidden">
              <summary
                aria-label="Меню"
                className="grid size-10 cursor-pointer list-none place-items-center rounded-ctl text-ink-2 hover:bg-raised [&::-webkit-details-marker]:hidden"
              >
                <MenuIcon aria-hidden className="size-5" />
              </summary>
              <nav
                aria-label="Публичные страницы"
                className="absolute right-0 top-full z-30 mt-1 min-w-44 rounded-card border border-line bg-surface p-1 shadow-lg"
              >
                <PublicNavLinks className="flex flex-col" />
              </nav>
            </details>
          ) : null}
        </div>
      </div>
    </header>
  );
}
