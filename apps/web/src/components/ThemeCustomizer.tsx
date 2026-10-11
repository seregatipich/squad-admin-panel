'use client';
import { useEffect, useState } from 'react';
import { Button, IconButton, Modal, PaletteIcon } from '@/components/ui';

/**
 * Личная тема оператора: основа (тона фона и текста), пресет акцентного цвета и масштаб текста, хранимые в
 * `localStorage` браузера. Значения пишутся в CSS-переменные `document.documentElement`,
 * поэтому настройка действует только у этого админа и не трогает чужой вид.
 */
const STORAGE_KEY = 'sq-theme';
/** Готовые CSS-переменные для `public/theme-init.js`; ключ должен совпадать. */
const SNAPSHOT_KEY = 'sq-theme-css';

interface ThemePrefs {
  /** Основа: тона фона, панелей, рамок и текста. */
  base: string;
  accent: string;
  /** Множитель размера базового шрифта, '1' | '1.1' | '1.2'. */
  scale: string;
  /** Скругление углов: id из {@link RADII}. */
  radius: string;
  /** Гарнитура: id из {@link FONTS}. */
  font: string;
}

const DEFAULT_PREFS: ThemePrefs = {
  base: 'forest',
  accent: 'olive',
  scale: '1',
  radius: 'standard',
  font: 'inter',
};

interface BasePreset {
  id: string;
  label: string;
  /** Цвета для образца в окне: фон страницы и панель. */
  swatch: readonly [string, string];
  /** Схема для нативных элементов (скроллбары, поля): светлая для белой основы. */
  scheme: 'dark' | 'light';
  /** Переопределения нейтральных токенов; пусто — берётся CSS по умолчанию. */
  vars: Record<string, string>;
}

/**
 * Собирает токены основы из девяти тонов: три уровня поверхностей, две линии и
 * четыре ступени текста. Нейтральная рампа Tailwind тоже переписывается:
 * часть страниц берёт `neutral-*` напрямую, а не семантические токены.
 */
function baseVars(t: {
  bg: string;
  surface: string;
  raised: string;
  line: string;
  line2: string;
  ink: string;
  ink2: string;
  ink3: string;
  ink4: string;
}): Record<string, string> {
  return {
    '--color-bg': t.bg,
    '--color-surface': t.surface,
    '--color-raised': t.raised,
    '--color-line': t.line,
    '--color-line-2': t.line2,
    '--color-ink': t.ink,
    '--color-ink-2': t.ink2,
    '--color-ink-3': t.ink3,
    '--color-ink-4': t.ink4,
    '--color-neutral-50': t.ink,
    '--color-neutral-100': t.ink,
    '--color-neutral-200': t.ink2,
    '--color-neutral-300': t.ink2,
    '--color-neutral-400': t.ink3,
    '--color-neutral-500': t.ink3,
    '--color-neutral-600': t.ink4,
    '--color-neutral-700': t.line2,
    '--color-neutral-800': t.line,
    '--color-neutral-900': t.surface,
    '--color-neutral-950': t.bg,
    '--color-zinc-800': t.line,
    '--color-zinc-900': t.surface,
  };
}

/** Тёмно-зелёная основа — по умолчанию и запасной вариант при неизвестном id. */
const DEFAULT_BASE: BasePreset = {
  id: 'forest',
  label: 'Тёмно-зелёный',
  swatch: ['#0b0d0c', '#171b19'],
  scheme: 'dark',
  vars: {},
};

/** На светлом фоне «чернила» плашек должны быть тёмными: светлые оттенки тёмной темы сливаются с белым. */
const LIGHT_INK: Record<string, string> = {
  '--color-accent-ink': 'color-mix(in srgb, var(--color-accent) 55%, black)',
  '--color-good-ink': '#2f6b45',
  '--color-warn-ink': '#8a6513',
  '--color-crit-ink': '#a3322b',
  '--kit-icon-filter': 'none',
};

/** Exported for the contrast test (`ThemeCustomizer.contrast.test.ts`). */
export const BASES: readonly BasePreset[] = [
  DEFAULT_BASE,
  {
    id: 'graphite',
    label: 'Серый графит',
    swatch: ['#0d0d0d', '#1a1a1a'],
    scheme: 'dark',
    vars: baseVars({
      bg: '#0d0d0d',
      surface: '#141414',
      raised: '#1a1a1a',
      line: '#262626',
      line2: '#383838',
      ink: '#ededed',
      ink2: '#bdbdbd',
      ink3: '#a6a6a6',
      ink4: '#838383',
    }),
  },
  {
    id: 'black',
    label: 'Чёрный',
    swatch: ['#000000', '#111111'],
    scheme: 'dark',
    vars: baseVars({
      bg: '#000000',
      surface: '#0a0a0a',
      raised: '#111111',
      line: '#1f1f1f',
      line2: '#333333',
      ink: '#f0f0f0',
      ink2: '#c0c0c0',
      ink3: '#a8a8a8',
      ink4: '#7d7d7d',
    }),
  },
  {
    id: 'slate',
    label: 'Сине-серый',
    swatch: ['#0c0e12', '#181c23'],
    scheme: 'dark',
    vars: baseVars({
      bg: '#0c0e12',
      surface: '#12151b',
      raised: '#181c23',
      line: '#242933',
      line2: '#343c4a',
      ink: '#eceff4',
      ink2: '#b9c1cf',
      ink3: '#a3acbb',
      ink4: '#7b8595',
    }),
  },
  {
    id: 'light',
    label: 'Белый',
    swatch: ['#f4f6f5', '#ffffff'],
    scheme: 'light',
    vars: {
      ...baseVars({
        bg: '#f2f4f3',
        surface: '#ffffff',
        raised: '#eaeeec',
        line: '#d3d9d6',
        line2: '#b4beb9',
        ink: '#131c17',
        ink2: '#34413a',
        ink3: '#4d5b53',
        ink4: '#616e67',
      }),
      ...LIGHT_INK,
    },
  },
  {
    id: 'graphite-light',
    label: 'Белый графит',
    swatch: ['#e4e6e8', '#f3f4f5'],
    scheme: 'light',
    vars: {
      ...baseVars({
        bg: '#e4e6e8',
        surface: '#f3f4f5',
        raised: '#dcdee1',
        line: '#c6c9ce',
        line2: '#a3a8b0',
        ink: '#16181c',
        ink2: '#2e3238',
        ink3: '#4a4f57',
        ink4: '#5d626a',
      }),
      ...LIGHT_INK,
    },
  },
  {
    id: 'swiss',
    label: 'Швейцарский',
    swatch: ['#ffffff', '#f1f1f1'],
    scheme: 'light',
    vars: {
      ...baseVars({
        bg: '#ffffff',
        surface: '#ffffff',
        raised: '#f1f1f1',
        line: '#cfcfcf',
        line2: '#111111',
        ink: '#000000',
        ink2: '#222222',
        ink3: '#444444',
        ink4: '#6d6d6d',
      }),
      ...LIGHT_INK,
    },
  },
  {
    id: 'warm',
    label: 'Тёплый светлый',
    swatch: ['#f5f1ea', '#fffdf9'],
    scheme: 'light',
    vars: {
      ...baseVars({
        bg: '#f5f1ea',
        surface: '#fffdf9',
        raised: '#ede7dc',
        line: '#d9d1c2',
        line2: '#bdb2a0',
        ink: '#1f1a14',
        ink2: '#3c352b',
        ink3: '#585042',
        ink4: '#6f6658',
      }),
      ...LIGHT_INK,
    },
  },
];

/** «Как в системе» — не пресет, а выбор белой или тёмно-зелёной основы по настройке ОС. */
const SYSTEM_BASE_ID = 'system';

function resolveBase(id: string): BasePreset {
  if (id === SYSTEM_BASE_ID) {
    const wantsLight =
      typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: light)').matches;
    const fallback = wantsLight ? 'light' : DEFAULT_BASE.id;
    return BASES.find((b) => b.id === fallback) ?? DEFAULT_BASE;
  }
  return BASES.find((b) => b.id === id) ?? DEFAULT_BASE;
}

interface AccentPreset {
  id: string;
  label: string;
  accent: string;
  accentInk: string;
  /**
   * Переопределения рамп `sky`/`blue`: в `globals.css` они статически
   * перекинуты на оливу, поэтому без них смена `--color-accent` меняла бы
   * только ссылки и один активный пункт навигации — кисточка выглядела
   * сломанной. Оттенки подобраны ступенями от акцента (светлее/темнее).
   */
  vars: Record<string, string>;
}

/** Оливковый — пресет по умолчанию и запасной вариант при неизвестном id. */
const DEFAULT_ACCENT: AccentPreset = {
  id: 'olive',
  label: 'Оливковый',
  accent: '#8fae78',
  accentInk: '#a9c493',
  vars: {},
};

/** Пресеты акцента: `--color-accent`/`--color-accent-ink` плюс рампа sky/blue. */
const ACCENTS: readonly AccentPreset[] = [
  DEFAULT_ACCENT,
  {
    id: 'blue',
    label: 'Синий',
    accent: '#6d9ec4',
    accentInk: '#93bcd8',
    vars: {
      '--color-sky-300': '#93bcd8',
      '--color-sky-400': '#6d9ec4',
      '--color-sky-500': '#5a8ab0',
      '--color-sky-900': '#243040',
      '--color-sky-950': '#1a2129',
      '--color-blue-500': '#5a8ab0',
    },
  },
  {
    id: 'violet',
    label: 'Фиолетовый',
    accent: '#a294d6',
    accentInk: '#bfb6e4',
    vars: {
      '--color-sky-300': '#bfb6e4',
      '--color-sky-400': '#a294d6',
      '--color-sky-500': '#8a7cc0',
      '--color-sky-900': '#2c2838',
      '--color-sky-950': '#1f1c27',
      '--color-blue-500': '#8a7cc0',
    },
  },
  {
    id: 'teal',
    label: 'Бирюзовый',
    accent: '#5fae9e',
    accentInk: '#8acabd',
    vars: {
      '--color-sky-300': '#8acabd',
      '--color-sky-400': '#5fae9e',
      '--color-sky-500': '#4d9184',
      '--color-sky-900': '#22322f',
      '--color-sky-950': '#182422',
      '--color-blue-500': '#4d9184',
    },
  },
  {
    id: 'pink',
    label: 'Розовый',
    accent: '#c98ba6',
    accentInk: '#dfadc2',
    vars: {
      '--color-sky-300': '#dfadc2',
      '--color-sky-400': '#c98ba6',
      '--color-sky-500': '#ad738e',
      '--color-sky-900': '#352630',
      '--color-sky-950': '#261c21',
      '--color-blue-500': '#ad738e',
    },
  },
  {
    id: 'amber',
    label: 'Янтарный',
    accent: '#c9a45c',
    accentInk: '#dec287',
    vars: {
      '--color-sky-300': '#dec287',
      '--color-sky-400': '#c9a45c',
      '--color-sky-500': '#a98a4a',
      '--color-sky-900': '#332a1c',
      '--color-sky-950': '#241e13',
      '--color-blue-500': '#a98a4a',
    },
  },
  {
    id: 'swiss-red',
    label: 'Швейцарский красный',
    accent: '#d52b1e',
    accentInk: '#e8574c',
    vars: {
      '--color-sky-300': '#e8574c',
      '--color-sky-400': '#d52b1e',
      '--color-sky-500': '#b82217',
      '--color-sky-900': '#3a1512',
      '--color-sky-950': '#2a0f0d',
      '--color-blue-500': '#b82217',
    },
  },
  {
    id: 'orange',
    label: 'Оранжевый',
    accent: '#e0833a',
    accentInk: '#eba26b',
    vars: {
      '--color-sky-300': '#eba26b',
      '--color-sky-400': '#e0833a',
      '--color-sky-500': '#bf6b2b',
      '--color-sky-900': '#38241a',
      '--color-sky-950': '#271913',
      '--color-blue-500': '#bf6b2b',
    },
  },
  {
    id: 'lime',
    label: 'Лаймовый',
    accent: '#a6c441',
    accentInk: '#c0d878',
    vars: {
      '--color-sky-300': '#c0d878',
      '--color-sky-400': '#a6c441',
      '--color-sky-500': '#869f33',
      '--color-sky-900': '#2b3217',
      '--color-sky-950': '#1e230f',
      '--color-blue-500': '#869f33',
    },
  },
  {
    id: 'cyan',
    label: 'Голубой',
    accent: '#3fb4d6',
    accentInk: '#78cde5',
    vars: {
      '--color-sky-300': '#78cde5',
      '--color-sky-400': '#3fb4d6',
      '--color-sky-500': '#2e96b5',
      '--color-sky-900': '#142f38',
      '--color-sky-950': '#0e2128',
      '--color-blue-500': '#2e96b5',
    },
  },
  {
    id: 'indigo',
    label: 'Индиго',
    accent: '#6272e0',
    accentInk: '#939eec',
    vars: {
      '--color-sky-300': '#939eec',
      '--color-sky-400': '#6272e0',
      '--color-sky-500': '#4d5bc0',
      '--color-sky-900': '#1d2140',
      '--color-sky-950': '#141730',
      '--color-blue-500': '#4d5bc0',
    },
  },
  {
    id: 'rose',
    label: 'Малиновый',
    accent: '#d6457f',
    accentInk: '#e6779f',
    vars: {
      '--color-sky-300': '#e6779f',
      '--color-sky-400': '#d6457f',
      '--color-sky-500': '#b5336a',
      '--color-sky-900': '#3a1527',
      '--color-sky-950': '#2a0e1c',
      '--color-blue-500': '#b5336a',
    },
  },
];

/** Все переменные, которые пресет может переопределить — снимаются при olive. */
const OVERRIDABLE_VARS = [
  '--color-accent',
  '--color-accent-ink',
  '--color-accent-dim',
  '--color-sky-300',
  '--color-sky-400',
  '--color-sky-500',
  '--color-sky-900',
  '--color-sky-950',
  '--color-blue-500',
] as const;

/** Все токены, которые меняет любая основа — снимаются при возврате к зелёной. */
const BASE_VARS = [...new Set(BASES.flatMap((b) => Object.keys(b.vars)))];

interface StylePreset {
  id: string;
  label: string;
  vars: Record<string, string>;
}

/**
 * Скругление: те же токены, что в `globals.css`, переопределённые на корне.
 * `rounded-full` не затрагивается — им рисуются точки статуса.
 */
function radiusVars(card: number, ctl: number, xs: number, sm: number): Record<string, string> {
  return {
    '--radius-card': `${card}px`,
    '--radius-ctl': `${ctl}px`,
    '--radius-xs': `${xs}px`,
    '--radius-sm': `${sm}px`,
    '--radius-md': `${ctl}px`,
    '--radius-lg': `${card}px`,
    '--radius-xl': `${card}px`,
    '--radius-2xl': `${card}px`,
    '--radius-3xl': `${card}px`,
  };
}

const RADII: readonly StylePreset[] = [
  { id: 'sharp', label: 'Острые', vars: radiusVars(0, 0, 0, 0) },
  { id: 'standard', label: 'Обычные', vars: {} },
  { id: 'round', label: 'Мягкие', vars: radiusVars(14, 10, 6, 8) },
];

const FONTS: readonly StylePreset[] = [
  { id: 'inter', label: 'Inter', vars: {} },
  {
    id: 'grotesk',
    label: 'Гротеск',
    vars: {
      '--font-sans': '"Helvetica Neue", Helvetica, Arial, "Liberation Sans", sans-serif',
    },
  },
];

/** Все переменные радиуса и шрифта — снимаются перед применением выбора. */
const STYLE_VARS = [...new Set([...RADII, ...FONTS].flatMap((p) => Object.keys(p.vars)))];

/** Готовые наборы: один клик ставит основу, акцент, скругление и шрифт сразу. */
const LOOKS: ReadonlyArray<{
  id: string;
  label: string;
  hint: string;
  prefs: Partial<ThemePrefs>;
}> = [
  {
    id: 'swiss',
    label: 'Швейцарский стиль',
    hint: 'белый лист, чёрный текст, красный акцент, острые углы, гротеск',
    prefs: {
      base: 'swiss',
      accent: 'swiss-red',
      radius: 'sharp',
      font: 'grotesk',
    },
  },
  {
    id: 'default',
    label: 'Ночной штаб',
    hint: 'стандартное тёмное оформление панели',
    prefs: { base: 'forest', accent: 'olive', radius: 'standard', font: 'inter' },
  },
];

const SCALES: ReadonlyArray<{ id: string; label: string }> = [
  { id: '1', label: 'Обычный' },
  { id: '1.1', label: 'Крупный' },
  { id: '1.2', label: 'Очень крупный' },
];

function readPrefs(): ThemePrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<ThemePrefs>;
    return {
      base:
        parsed.base !== undefined &&
        (parsed.base === SYSTEM_BASE_ID || BASES.some((b) => b.id === parsed.base))
          ? parsed.base
          : 'forest',
      accent:
        parsed.accent !== undefined && ACCENTS.some((a) => a.id === parsed.accent)
          ? parsed.accent
          : 'olive',
      scale:
        parsed.scale !== undefined && SCALES.some((s) => s.id === parsed.scale)
          ? parsed.scale
          : '1',
      radius:
        parsed.radius !== undefined && RADII.some((r) => r.id === parsed.radius)
          ? parsed.radius
          : 'standard',
      font:
        parsed.font !== undefined && FONTS.some((f) => f.id === parsed.font)
          ? parsed.font
          : 'inter',
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function applyPrefs(prefs: ThemePrefs) {
  const root = document.documentElement;
  const accent = ACCENTS.find((a) => a.id === prefs.accent) ?? DEFAULT_ACCENT;
  const base = resolveBase(prefs.base);
  for (const name of BASE_VARS) root.style.removeProperty(name);
  // Оливковый — тема по умолчанию: стираем переопределения, берём CSS.
  // Остальные пресеты пишут и акцент, и производную рампу sky/blue.
  if (prefs.accent === 'olive') {
    for (const name of OVERRIDABLE_VARS) root.style.removeProperty(name);
  } else {
    root.style.setProperty('--color-accent', accent.accent);
    root.style.setProperty('--color-accent-ink', accent.accentInk);
    const rgb = hexToRgb(accent.accent);
    if (rgb) root.style.setProperty('--color-accent-dim', `rgb(${rgb} / 0.14)`);
    for (const [name, value] of Object.entries(accent.vars)) {
      root.style.setProperty(name, value);
    }
  }
  // Основа ставится после акцента: белая перекрывает светлые *-ink акцента.
  for (const [name, value] of Object.entries(base.vars)) {
    root.style.setProperty(name, value);
  }
  root.style.colorScheme = base.scheme;
  for (const name of STYLE_VARS) root.style.removeProperty(name);
  const radius = RADII.find((r) => r.id === prefs.radius);
  const font = FONTS.find((f) => f.id === prefs.font);
  for (const [name, value] of Object.entries({ ...radius?.vars, ...font?.vars })) {
    root.style.setProperty(name, value);
  }
  // Все размеры в панели заданы в rem (Tailwind), поэтому масштаб меняет
  // размер шрифта на корне: растут и текст, и отступы разом. Раньше значение
  // писалось на body — оно влияло только на элементы без собственного text-*,
  // то есть почти ни на что, и кисточка выглядела сломанной.
  if (prefs.scale === '1') {
    root.style.removeProperty('font-size');
  } else {
    root.style.fontSize = `${16 * Number(prefs.scale)}px`;
  }
  // Снимок для /theme-init.js: скрипт в <head> ставит тему до первой отрисовки,
  // и белая тема не мигает тёмным фоном при каждой загрузке.
  const vars: Record<string, string> = {};
  for (const name of [...OVERRIDABLE_VARS, ...BASE_VARS, ...STYLE_VARS]) {
    const value = root.style.getPropertyValue(name);
    if (value) vars[name] = value;
  }
  try {
    localStorage.setItem(
      SNAPSHOT_KEY,
      JSON.stringify({ vars, scheme: base.scheme, fontSize: root.style.fontSize }),
    );
  } catch {
    // Приватный режим: тема применится после загрузки, без предварительного применения.
  }
}

interface BaseGroup {
  title: string;
  items: readonly BasePreset[];
}

const BASE_GROUPS: readonly BaseGroup[] = [
  { title: 'Тёмные', items: BASES.filter((b) => b.scheme === 'dark') },
  { title: 'Светлые', items: BASES.filter((b) => b.scheme === 'light') },
];

/** Мини-макет страницы: фон, панель и три строки текста — видно, как будет выглядеть панель. */
function BasePreview({ base }: { base: BasePreset }) {
  const ink = base.scheme === 'light' ? '#3c4440' : '#b8c4bd';
  return (
    <span
      aria-hidden="true"
      className="grid h-9 w-12 shrink-0 place-items-center rounded-sm border border-line-2"
      style={{ backgroundColor: base.swatch[0] }}
    >
      <span
        className="grid h-6 w-9 content-center gap-0.5 rounded-sm px-1"
        style={{ backgroundColor: base.swatch[1] }}
      >
        <span className="h-0.5 w-6 rounded-full" style={{ backgroundColor: ink }} />
        <span className="h-0.5 w-4 rounded-full opacity-60" style={{ backgroundColor: ink }} />
      </span>
    </span>
  );
}

function hexToRgb(hex: string): string | null {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match?.[1]) return null;
  const value = Number.parseInt(match[1], 16);
  return `${(value >> 16) & 0xff} ${(value >> 8) & 0xff} ${value & 0xff}`;
}

/**
 * Кнопка-кисточка в шапке: открывает окно с выбором акцентного цвета и
 * масштаба текста. Выбор применяется сразу и запоминается в `localStorage`.
 */
export function ThemeCustomizer() {
  const [open, setOpen] = useState(false);
  const [prefs, setPrefs] = useState<ThemePrefs>(DEFAULT_PREFS);

  // Подхватываем сохранённую тему после монтирования — до гидрации
  // localStorage недоступен, поэтому первая отрисовка всегда дефолтная.
  useEffect(() => {
    const saved = readPrefs();
    setPrefs(saved);
    applyPrefs(saved);
  }, []);

  // «Как в системе» следует за переключением темы ОС на лету.
  useEffect(() => {
    if (prefs.base !== SYSTEM_BASE_ID) return;
    const query = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = () => applyPrefs(prefs);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, [prefs]);

  const reset = () => {
    setPrefs(DEFAULT_PREFS);
    applyPrefs(DEFAULT_PREFS);
    try {
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(SNAPSHOT_KEY);
    } catch {
      // Нет localStorage — нечего чистить.
    }
  };

  const update = (patch: Partial<ThemePrefs>) => {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    applyPrefs(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Приватный режим без localStorage: тема живёт до закрытия вкладки.
    }
  };

  return (
    <>
      <IconButton icon={<PaletteIcon />} label="Оформление панели" onClick={() => setOpen(true)} />
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        size="sm"
        title="Оформление"
        description="Настройки видны только вам и хранятся в этом браузере."
        closeLabel="Закрыть"
        footer={
          <>
            <Button variant="ghost" onClick={reset}>
              Сбросить
            </Button>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Готово
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <section>
            <h3 className="mb-2 text-xs font-medium uppercase tracking-[0.08em] text-ink-3">
              Готовые стили
            </h3>
            <ul className="grid gap-2">
              {LOOKS.map((look) => (
                <li key={look.id}>
                  <button
                    type="button"
                    onClick={() => update(look.prefs)}
                    className="flex w-full min-w-0 flex-col items-start rounded-ctl border border-line bg-raised px-3 py-2 text-left transition-colors hover:border-accent"
                  >
                    <span className="text-sm font-semibold text-ink">{look.label}</span>
                    <span className="text-2xs text-ink-3">{look.hint}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
          <section>
            <h3 className="mb-2 text-xs font-medium uppercase tracking-[0.08em] text-ink-3">
              Основа
            </h3>
            <button
              type="button"
              onClick={() => update({ base: SYSTEM_BASE_ID })}
              aria-pressed={prefs.base === SYSTEM_BASE_ID}
              className={`mb-3 flex w-full min-w-0 items-center gap-2 rounded-ctl border px-2.5 py-2 text-xs transition-colors ${
                prefs.base === SYSTEM_BASE_ID
                  ? 'border-accent bg-accent-dim text-ink'
                  : 'border-line bg-raised text-ink-3 hover:border-line-2'
              }`}
            >
              <span
                aria-hidden="true"
                className="h-9 w-12 shrink-0 rounded-sm border border-line-2"
                style={{ background: 'linear-gradient(135deg, #0b0d0c 50%, #ffffff 50%)' }}
              />
              <span className="min-w-0 truncate">Как в системе (авто)</span>
            </button>
            {BASE_GROUPS.map((group) => (
              <div key={group.title} className="mb-3 last:mb-0">
                <p className="mb-1.5 text-2xs font-medium uppercase tracking-[0.08em] text-ink-4">
                  {group.title}
                </p>
                <ul className="grid grid-cols-2 gap-2">
                  {group.items.map((base) => (
                    <li key={base.id}>
                      <button
                        type="button"
                        onClick={() => update({ base: base.id })}
                        aria-pressed={prefs.base === base.id}
                        className={`flex w-full min-w-0 items-center gap-2 rounded-ctl border px-2.5 py-2 text-xs transition-colors ${
                          prefs.base === base.id
                            ? 'border-accent bg-accent-dim text-ink'
                            : 'border-line bg-raised text-ink-3 hover:border-line-2'
                        }`}
                      >
                        <BasePreview base={base} />
                        <span className="min-w-0 truncate">{base.label}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </section>
          <section>
            <h3 className="mb-2 text-xs font-medium uppercase tracking-[0.08em] text-ink-3">
              Акцентный цвет
            </h3>
            {/* Две колонки, а не три: при крупном масштабе текста подписи
                «Фиолетовый»/«Бирюзовый» не помещались в треть ширины окна и
                вылезали за рамку кнопки. */}
            <ul className="grid grid-cols-2 gap-2">
              {ACCENTS.map((accent) => (
                <li key={accent.id}>
                  <button
                    type="button"
                    onClick={() => update({ accent: accent.id })}
                    aria-pressed={prefs.accent === accent.id}
                    className={`flex w-full min-w-0 items-center gap-2 rounded-ctl border px-2.5 py-2 text-xs transition-colors ${
                      prefs.accent === accent.id
                        ? 'border-accent bg-accent-dim text-ink'
                        : 'border-line bg-raised text-ink-3 hover:border-line-2'
                    }`}
                  >
                    <span
                      className="size-4 shrink-0 rounded-full border border-line-2"
                      style={{ backgroundColor: accent.accent }}
                    />
                    <span className="min-w-0 truncate">{accent.label}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
          <section>
            <h3 className="mb-2 text-xs font-medium uppercase tracking-[0.08em] text-ink-3">
              Скругление углов
            </h3>
            <div className="flex flex-wrap gap-2">
              {RADII.map((radius) => (
                <Button
                  key={radius.id}
                  variant={prefs.radius === radius.id ? 'primary' : 'secondary'}
                  className="min-w-0 flex-1"
                  aria-pressed={prefs.radius === radius.id}
                  onClick={() => update({ radius: radius.id })}
                >
                  {radius.label}
                </Button>
              ))}
            </div>
          </section>
          <section>
            <h3 className="mb-2 text-xs font-medium uppercase tracking-[0.08em] text-ink-3">
              Шрифт
            </h3>
            <div className="flex flex-wrap gap-2">
              {FONTS.map((font) => (
                <Button
                  key={font.id}
                  variant={prefs.font === font.id ? 'primary' : 'secondary'}
                  className="min-w-0 flex-1"
                  aria-pressed={prefs.font === font.id}
                  onClick={() => update({ font: font.id })}
                >
                  {font.label}
                </Button>
              ))}
            </div>
          </section>
          <section>
            <h3 className="mb-2 text-xs font-medium uppercase tracking-[0.08em] text-ink-3">
              Размер текста
            </h3>
            {/* flex-wrap: при крупном масштабе три кнопки с длинными
                подписями переносятся, а не переполняют окно. */}
            <div className="flex flex-wrap gap-2">
              {SCALES.map((scale) => (
                <Button
                  key={scale.id}
                  variant={prefs.scale === scale.id ? 'primary' : 'secondary'}
                  className="min-w-0 flex-1"
                  aria-pressed={prefs.scale === scale.id}
                  onClick={() => update({ scale: scale.id })}
                >
                  {scale.label}
                </Button>
              ))}
            </div>
          </section>
        </div>
      </Modal>
    </>
  );
}
