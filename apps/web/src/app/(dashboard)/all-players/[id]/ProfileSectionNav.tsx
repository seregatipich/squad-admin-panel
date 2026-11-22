'use client';

import { type CSSProperties, useCallback, useEffect, useRef, useState } from 'react';

/** Раздел профиля в ряду «вкладок»: якорь на странице, подпись и (если известно) число записей. */
export interface ProfileSection {
  id: string;
  label: string;
  count?: number;
}

/**
 * Ряд «вкладок» профиля (§2.C: Обзор · Наказания · Чат · Онлайн · Заметки (n) · Доказательства).
 * Активный раздел подсвечен: после клика по якорю и при прокрутке — тот, чей блок сейчас
 * верхний под шапкой (review-pkg4 W4б).
 * Это переходы по якорям, а не скрытие блоков: все карточки остаются на странице, как раньше,
 * ссылки вида `/all-players/:id#notes` из ленты заметок теперь ведут к своему блоку.
 * На телефоне ряд прокручивается вбок (макет `player-profile-mobile.png`).
 */
export function ProfileSectionNav({ sections }: { sections: readonly ProfileSection[] }) {
  const [active, setActive] = useState<string | null>(sections[0]?.id ?? null);
  const ids = sections.map((section) => section.id).join(' ');
  const navRef = useRef<HTMLElement>(null);
  // Какие края ряда сейчас обрезаны: затухание только там, куда ещё можно прокрутить.
  const [edges, setEdges] = useState({ start: false, end: true });
  const syncEdges = useCallback(() => {
    const nav = navRef.current;
    if (!nav) return;
    const start = nav.scrollLeft > 1;
    const end = nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 1;
    setEdges((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
  }, []);

  useEffect(() => {
    syncEdges();
    const nav = navRef.current;
    if (!nav || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(syncEdges);
    observer.observe(nav);
    return () => observer.disconnect();
  }, [syncEdges]);

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const targets = ids
      .split(' ')
      .map((id) => document.getElementById(id))
      .filter((el): el is HTMLElement => el !== null);
    if (targets.length === 0) return;
    const visible = new Map<string, number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) visible.set(entry.target.id, entry.boundingClientRect.top);
          else visible.delete(entry.target.id);
        }
        // Вложенные блоки (Обзор содержит остальные): берём самый глубокий из видимых —
        // тот, что идёт в документе позже.
        const order = ids.split(' ');
        const current = order.filter((id) => visible.has(id)).at(-1);
        if (current) setActive(current);
      },
      // Полоса под липкой шапкой: раздел активен, пока его верх в верхней трети экрана.
      { rootMargin: '-96px 0px -66% 0px' },
    );
    for (const target of targets) observer.observe(target);
    return () => observer.disconnect();
  }, [ids]);

  return (
    <nav
      ref={navRef}
      aria-label="Разделы профиля"
      onScroll={syncEdges}
      // Затухание краёв на узком экране: видно, что ряд прокручивается вбок, а в конце прокрутки
      // последняя вкладка не приглушена (§1.7, review-pkg4 W4а + нит).
      style={
        {
          '--fade-l': edges.start ? '2.5rem' : '0px',
          '--fade-r': edges.end ? '2.5rem' : '0px',
        } as CSSProperties
      }
      className="-mx-1 overflow-x-auto px-1 max-md:[mask-image:linear-gradient(to_right,transparent,#000_var(--fade-l),#000_calc(100%-var(--fade-r)),transparent)] max-md:[-webkit-mask-image:linear-gradient(to_right,transparent,#000_var(--fade-l),#000_calc(100%-var(--fade-r)),transparent)]"
    >
      <ul className="flex w-max min-w-full gap-1 border-b border-line">
        {sections.map((section) => (
          <li key={section.id}>
            <a
              href={`#${section.id}`}
              aria-current={active === section.id ? 'location' : undefined}
              onClick={() => setActive(section.id)}
              className={`-mb-px inline-flex h-9 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 text-[13px] no-underline transition-colors duration-150 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:h-10 ${
                active === section.id
                  ? 'border-accent text-ink'
                  : 'border-transparent text-ink-3 hover:border-line-2'
              }`}
            >
              {section.label}
              {section.count !== undefined && section.count > 0 ? (
                <span className="text-2xs tabular-nums text-ink-4">{section.count}</span>
              ) : null}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Класс обёртки блока-цели: якорь не прячется под липкой шапкой панели и рядом вкладок. */
export const PROFILE_ANCHOR = 'scroll-mt-[calc(var(--chrome-h,48px)+1rem)]';
