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
 * Активный раздел подсвечен: после клика по якорю — выбранный (до конца прокрутки), при
 * прокрутке — самый поздний раздел, чей верх дошёл до шапки, у низа страницы — последний
 * (review-pkg4 W4б, review-pkg6 W1).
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

  // После клика по вкладке держим её выбранной, пока идёт плавная прокрутка к якорю:
  // иначе по пути подсвечиваются соседние разделы (ревью П6 W1).
  const clickLockRef = useRef<{ id: string; until: number; endedAt?: number } | null>(null);

  useEffect(() => {
    const order = ids.split(' ').filter(Boolean);
    if (order.length === 0) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const lock = clickLockRef.current;
      if (lock) {
        if (lock.endedAt !== undefined || Date.now() < lock.until) return;
        clickLockRef.current = null;
      }
      const doc = document.documentElement;
      // Внизу страницы последний раздел может так и не дойти до верха — активируем его у низа.
      if (window.scrollY > 0 && window.innerHeight + window.scrollY >= doc.scrollHeight - 4) {
        setActive(order[order.length - 1] ?? null);
        return;
      }
      // Активен самый поздний раздел, чей верх уже дошёл до полосы под липкой шапкой и вкладками.
      const chrome = Number.parseFloat(getComputedStyle(doc).getPropertyValue('--chrome-h')) || 48;
      const line = chrome + 64;
      let current = order[0] ?? null;
      for (const id of order) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top <= line) current = id;
      }
      setActive(current);
    };
    const schedule = () => {
      // Новая прокрутка уже после конца прокрутки к якорю — это пользователь: снова следим.
      const lock = clickLockRef.current;
      if (lock?.endedAt !== undefined && Date.now() - lock.endedAt > 150) {
        clickLockRef.current = null;
      }
      if (frame === 0) frame = window.requestAnimationFrame(update);
    };
    // Конец прокрутки к якорю: выбранная вкладка остаётся, пересчёт — со следующей прокрутки
    // пользователя (иначе у низа страницы «Заметки» сменялись бы «Доказательствами»).
    const release = () => {
      const lock = clickLockRef.current;
      if (lock && lock.endedAt === undefined) lock.endedAt = Date.now();
    };
    schedule();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    window.addEventListener('scrollend', release);
    return () => {
      if (frame !== 0) window.cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scrollend', release);
    };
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
              onClick={() => {
                // Держим выбор до конца плавной прокрутки (`scrollend`), но не дольше 1,5 с.
                clickLockRef.current = { id: section.id, until: Date.now() + 1500 };
                setActive(section.id);
              }}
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
