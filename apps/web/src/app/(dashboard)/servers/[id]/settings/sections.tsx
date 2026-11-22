'use client';

import { type ReactNode, useEffect, useId, useState } from 'react';
import { Select } from '@/components/ui';

/** Разделы страницы настроек сервера (§2.B): «Опасная зона» — всегда последняя. */
export const SECTION_TITLE = {
  connection: 'Подключение',
  logs: 'Логи и конфиги',
  game: 'Игра',
  admins: 'Админы и баны',
  tags: 'Теги',
  danger: 'Опасная зона',
} as const;

export type SectionKey = keyof typeof SECTION_TITLE;

const KEYS = Object.keys(SECTION_TITLE) as SectionKey[];
const anchor = (key: SectionKey) => `settings-${key}`;

/** Раздел страницы: заголовок-якорь и карточки под ним. */
export function SettingsSection({
  section: id,
  title,
  titleHidden = false,
  className,
  children,
}: {
  section: SectionKey;
  title: string;
  /** Первая карточка раздела называется так же — второй заголовок не нужен. */
  titleHidden?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const headingId = `${anchor(id)}-title`;
  return (
    <section
      id={anchor(id)}
      aria-labelledby={titleHidden ? undefined : headingId}
      data-settings-section={id}
      className={`scroll-mt-[calc(var(--chrome-h,3rem)+1rem)] space-y-3 ${className ?? ''}`}
    >
      {titleHidden ? null : (
        <h2
          id={headingId}
          className={`text-[11px] font-medium tracking-wider uppercase ${
            id === 'danger' ? 'text-crit-ink' : 'text-ink-4'
          }`}
        >
          {title}
        </h2>
      )}
      {children}
    </section>
  );
}

/** Событие «перешли к разделу кликом»: навигатор и селектор подсвечивают его сразу. */
const JUMP_EVENT = 'server-settings:jump';

/** Страница докручена до низа: последний короткий раздел до верхней трети окна не доедет. */
function atPageBottom(): boolean {
  return window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
}

/**
 * Раздел, который сейчас у верхнего края окна, — для подсветки навигатора. После клика по
 * разделу подсвечен он, пока пользователь сам не начнёт прокручивать: короткая «Опасная зона»
 * в конце не доезжает до верхней трети окна, и наблюдатель отдал бы подсветку предыдущему (Н1).
 */
function useCurrentSection(): SectionKey {
  const [current, setCurrent] = useState<SectionKey>('connection');
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const visible = new Map<SectionKey, boolean>();
    let pinned: SectionKey | null = null;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const key = (entry.target as HTMLElement).dataset.settingsSection as SectionKey;
          visible.set(key, entry.isIntersecting);
        }
        if (pinned) return;
        const last = KEYS[KEYS.length - 1];
        if (last && atPageBottom() && document.getElementById(anchor(last))) {
          setCurrent(last);
          return;
        }
        const first = KEYS.find((key) => visible.get(key));
        if (first) setCurrent(first);
      },
      // Верхняя треть окна под шапкой: раздел становится текущим, когда доходит до неё.
      { rootMargin: '-15% 0px -60% 0px' },
    );
    for (const key of KEYS) {
      const element = document.getElementById(anchor(key));
      if (element) observer.observe(element);
    }
    const onJump = (event: Event) => {
      pinned = (event as CustomEvent<SectionKey>).detail;
      setCurrent(pinned);
    };
    // Своя прокрутка снимает закрепление: дальше раздел снова определяет наблюдатель.
    const unpin = () => {
      pinned = null;
    };
    window.addEventListener(JUMP_EVENT, onJump);
    window.addEventListener('wheel', unpin, { passive: true });
    window.addEventListener('touchmove', unpin, { passive: true });
    window.addEventListener('keydown', unpin);
    return () => {
      observer.disconnect();
      window.removeEventListener(JUMP_EVENT, onJump);
      window.removeEventListener('wheel', unpin);
      window.removeEventListener('touchmove', unpin);
      window.removeEventListener('keydown', unpin);
    };
  }, []);
  return current;
}

function jump(key: SectionKey) {
  window.dispatchEvent(new CustomEvent<SectionKey>(JUMP_EVENT, { detail: key }));
  document.getElementById(anchor(key))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  history.replaceState(null, '', `#${anchor(key)}`);
}

const LINK =
  'flex h-8 w-full items-center rounded-md px-2 text-left text-[13px] no-underline transition-colors duration-150';

/** Левый навигатор 200px по разделам страницы (§2.B, как у `SettingsFrame`). */
export function SectionNav() {
  const current = useCurrentSection();
  return (
    <nav
      aria-label="Разделы настроек сервера"
      className="sticky top-[calc(var(--chrome-h,3rem)+1rem)]"
    >
      {KEYS.map((key) => (
        <a
          key={key}
          href={`#${anchor(key)}`}
          aria-current={key === current ? 'location' : undefined}
          onClick={(event) => {
            event.preventDefault();
            jump(key);
          }}
          className={`${LINK} ${
            key === current
              ? 'bg-raised text-ink shadow-[inset_2px_0_0_var(--color-accent)]'
              : key === 'danger'
                ? 'text-crit-ink hover:bg-raised'
                : 'text-ink-2 hover:bg-raised hover:text-ink'
          }`}
        >
          {SECTION_TITLE[key]}
        </a>
      ))}
    </nav>
  );
}

/** На узком экране вместо навигатора — выбор «Раздел настроек». */
export function SectionPicker() {
  const current = useCurrentSection();
  const id = useId();
  return (
    <div className="lg:hidden">
      <label htmlFor={id} className="sr-only">
        Раздел настроек
      </label>
      <Select id={id} value={current} onChange={(event) => jump(event.target.value as SectionKey)}>
        {KEYS.map((key) => (
          <option key={key} value={key}>
            {SECTION_TITLE[key]}
          </option>
        ))}
      </Select>
    </div>
  );
}

/**
 * Длинное объяснение карточки, свёрнутое в «Как это работает» (§1.5): под заголовком остаётся
 * одна строка сути, остальное — по клику.
 */
export function HowItWorks({ summary, children }: { summary: ReactNode; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <p className="text-sm text-ink-2">{summary}</p>
      <details className="text-xs text-ink-3">
        <summary className="cursor-pointer text-accent pointer-coarse:py-3">
          Как это работает
        </summary>
        <div className="mt-1.5 space-y-1.5 text-sm text-ink-2">{children}</div>
      </details>
    </div>
  );
}
