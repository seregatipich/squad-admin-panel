'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

/** Публичные страницы, между которыми ходит шапка (§2.H). */
const PUBLIC_LINKS = [
  { href: '/stats', label: 'Статистика' },
  { href: '/public/clans', label: 'Кланы' },
  { href: '/public/whitelist', label: 'Заявка' },
] as const;

function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** Ссылки публичной шапки; текущая страница — `aria-current` и цвет `ink`. */
export function PublicNavLinks({ className }: { className?: string }) {
  const pathname = usePathname() ?? '';
  return (
    <ul className={className}>
      {PUBLIC_LINKS.map((link) => {
        const active = isActive(pathname, link.href);
        return (
          <li key={link.href}>
            <Link
              href={link.href}
              aria-current={active ? 'page' : undefined}
              className={`flex h-8 items-center rounded-ctl px-2.5 text-[13px] no-underline hover:bg-raised hover:text-ink pointer-coarse:h-10 ${
                active ? 'font-medium text-ink' : 'text-ink-3'
              }`}
            >
              {link.label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
