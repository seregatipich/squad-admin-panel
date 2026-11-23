'use client';

import { Fragment, type ReactNode, useEffect, useId, useState } from 'react';
import { Code, Select } from '@/components/ui';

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

/** Высота шапки (`--chrome-h`), под которой начинается видимая часть страницы. */
function chromeHeight(): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--chrome-h');
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) && value > 0 ? value : 48;
}

/**
 * Раздел под «линией чтения» — для подсветки навигатора. Линия — на трети видимой части окна под
 * шапкой: текущий раздел — последний, чей верх уже поднялся до неё, у самого низа страницы — последний
 * раздел. Считается по прокрутке, а не IntersectionObserver: наблюдатель брал первый раздел,
 * задевающий полосу, и высокий «Подключение» держал подсветку, когда на экране уже «Логи и конфиги»
 * (как вкладки профиля, ревью П6 W1). После клика по разделу подсвечен он, пока пользователь сам не
 * начнёт прокручивать: короткая «Опасная зона» в конце до линии не доезжает (Н1).
 */
function useCurrentSection(): SectionKey {
  const [current, setCurrent] = useState<SectionKey>('connection');
  useEffect(() => {
    let pinned: SectionKey | null = null;
    let frame = 0;
    const recompute = () => {
      frame = 0;
      if (pinned) return;
      const present = KEYS.filter((key) => document.getElementById(anchor(key)));
      const first = present[0];
      const last = present[present.length - 1];
      if (!first || !last) return;
      // В самом верху страницы (и первый раздел не уехал вверх) — всегда первый раздел: пока
      // разделы догружаются, их верх весь у линии чтения, и без этого подсвечивалась бы «Опасная зона».
      const firstTop = document.getElementById(anchor(first))?.getBoundingClientRect().top ?? 0;
      if (window.scrollY <= 0 && firstTop >= 0) {
        setCurrent(first);
        return;
      }
      if (atPageBottom() && window.scrollY > 0) {
        setCurrent(last);
        return;
      }
      const chrome = chromeHeight();
      const line = chrome + (window.innerHeight - chrome) / 3;
      let next: SectionKey = first;
      for (const key of present) {
        const top = document.getElementById(anchor(key))?.getBoundingClientRect().top ?? 0;
        if (top <= line) next = key;
      }
      setCurrent(next);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(recompute);
    };
    const onJump = (event: Event) => {
      pinned = (event as CustomEvent<SectionKey>).detail;
      setCurrent(pinned);
    };
    // Своя прокрутка снимает закрепление: дальше раздел снова считается по прокрутке.
    const unpin = () => {
      pinned = null;
    };
    window.addEventListener(JUMP_EVENT, onJump);
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    window.addEventListener('wheel', unpin, { passive: true });
    window.addEventListener('touchmove', unpin, { passive: true });
    window.addEventListener('keydown', unpin);
    // Разделы догружаются и меняют высоту без прокрутки — пересчёт и тогда, а не только по scroll/resize.
    const resizeObserver =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    resizeObserver?.observe(document.body);
    schedule();
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener(JUMP_EVENT, onJump);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('wheel', unpin);
      window.removeEventListener('touchmove', unpin);
      window.removeEventListener('keydown', unpin);
      resizeObserver?.disconnect();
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
    // Подпись видима и отделена отступом: иначе селект читается как продолжение кнопки
    // «Раздел: Настройки» над ним (раздел сервера), а это подраздел страницы настроек.
    <div className="space-y-1 pt-2 lg:hidden">
      <label htmlFor={id} className="block text-xs text-ink-3">
        Подраздел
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

/** Общий `Code` из UI-кита; реэкспорт — чтобы секции настроек импортировали его отсюда, как раньше. */
export { Code };

/**
 * Технические имена внутри готовой фразы: воркеры (`worker-rcon`, `config-sync`), таймер
 * `squad-config-push`, файлы `*.cfg` / `*.log`, `tail -F`, `AdminBan`, `authorized_keys`, пути `~/…`
 * и права вида
 * `config:edit`.
 */
const TECH_TOKEN =
  /(worker-[a-z-]+|squad-config-push|[Cc]onfig-sync|tail -F|AdminBan|authorized_keys|~\/[\w./-]+|[\w*-]*\.(?:cfg|log)\b|\b[a-z_]+:[a-z_]+\b)/g;

/**
 * Фраза с техническими именами в `<code>` — текст тот же, меняется только оформление
 * (как в «Источнике логов (SSH)»). Для подписей-атрибутов (`title`, `aria-label`) не годится:
 * там остаётся строка.
 */
export function withCode(text: string): ReactNode {
  const parts = text.split(TECH_TOKEN);
  if (parts.length === 1) return text;
  return parts.map((part, index) =>
    index % 2 === 1 ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: части одной неизменной строки
      <Code key={index}>{part}</Code>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: части одной неизменной строки
      <Fragment key={index}>{part}</Fragment>
    ),
  );
}
