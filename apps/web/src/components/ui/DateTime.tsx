import { INTL_LOCALE } from '@/i18n/config';

/**
 * Тексты относительного времени. Примитив ничего не склоняет и не переводит
 * сам: «5 минут назад» и «5 minutes ago» отличаются не только словами, но и
 * правилами выбора формы, поэтому строку целиком отдаёт вызывающая сторона.
 */
export type RelativeLabels = {
  justNow: string;
  secondsAgo: (n: number) => string;
  minutesAgo: (n: number) => string;
  hoursAgo: (n: number) => string;
  daysAgo: (n: number) => string;
};

/*
 * Набор опций фиксирован и задан явно. `toLocaleString()` без опций отдаёт
 * разный формат в зависимости от браузера и версии ICU, из-за чего соседние
 * списки панели показывают одно и то же время по-разному. `hourCycle: 'h23'`,
 * а не `hour12: false`: последний в части локалей разрешается в h24 и печатает
 * полночь как «24:05».
 */
const ABSOLUTE_OPTIONS: Intl.DateTimeFormatOptions = {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
};

/*
 * Только время суток — для колонок, где дата не несёт информации. Часовой цикл тот же, что
 * в полном формате, чтобы «00:05» не превращалось в «12:05 AM».
 */
const CLOCK_OPTIONS: Intl.DateTimeFormatOptions = {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
};

/*
 * Короткий формат списков (§1.2): «22.11 15:44». Год печатается, только если он не текущий
 * («22.11.2027 15:44»), чтобы срок через год не читался как ближайшая дата. Полное значение
 * с секундами остаётся в подсказке `DateTime`.
 */
const SHORT_OPTIONS: Intl.DateTimeFormatOptions = {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
};

/* Порог «только что»: моложе 10 с событие показывается как «сейчас». */
const JUST_NOW_MS = 10_000;

function toDate(value: string | number | Date): Date | null {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/*
 * Конструктор Intl.DateTimeFormat дорог, а список строк форматирует сотни дат
 * за рендер: форматтеры кэшируются по локали.
 */
const absoluteFormatters = new Map<string, Intl.DateTimeFormat>();
const clockFormatters = new Map<string, Intl.DateTimeFormat>();
const zonedAbsoluteFormatters = new Map<string, Intl.DateTimeFormat>();
const shortFormatters = new Map<string, Intl.DateTimeFormat>();
const shortDayFormatters = new Map<string, Intl.DateTimeFormat>();

function cachedFormatter(
  cache: Map<string, Intl.DateTimeFormat>,
  key: string,
  options: Intl.DateTimeFormatOptions,
  locale: string = key,
): Intl.DateTimeFormat {
  let formatter = cache.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options);
    cache.set(key, formatter);
  }
  return formatter;
}

function absoluteFor(date: Date, locale: string, timeZone?: string): string {
  if (timeZone === undefined) {
    return cachedFormatter(absoluteFormatters, locale, ABSOLUTE_OPTIONS).format(date);
  }
  return cachedFormatter(
    zonedAbsoluteFormatters,
    `${locale}|${timeZone}`,
    { ...ABSOLUTE_OPTIONS, timeZone },
    locale,
  ).format(date);
}

function shortFor(date: Date, locale: string, now: number = Date.now()): string {
  const parts = cachedFormatter(shortFormatters, locale, SHORT_OPTIONS).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value ?? '';
  const sameYear = new Date(now).getFullYear() === date.getFullYear();
  const day = `${part('day')}.${part('month')}${sameYear ? '' : `.${part('year')}`}`;
  return `${day} ${part('hour')}:${part('minute')}`;
}

function relativeFor(date: Date, now: number, labels: RelativeLabels): string {
  const diff = now - date.getTime();
  // Отрицательная разница — рассинхронизация часов клиента и сервера, а не
  // будущее событие: «через −3 секунды» показывать некорректно.
  if (diff < JUST_NOW_MS) return labels.justNow;

  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return labels.secondsAgo(seconds);

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return labels.minutesAgo(minutes);

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return labels.hoursAgo(hours);

  return labels.daysAgo(Math.floor(hours / 24));
}

/**
 * Абсолютное время в едином формате панели — ДД.ММ.ГГГГ, ЧЧ:ММ:СС для
 * локалей с таким порядком полей.
 *
 * @param value момент времени: ISO-строка, миллисекунды эпохи или `Date`.
 * @param locale локаль форматирования; по умолчанию — единственная локаль панели.
 * @param timeZone IANA-пояс (например, `'UTC'`); без него — пояс среды, то есть
 *   браузера зрителя.
 * @returns отформатированная строка либо `null`, если дата невалидна.
 */
export function formatAbsolute(
  value: string | number | Date,
  locale: string = INTL_LOCALE,
  timeZone?: string,
): string | null {
  const date = toDate(value);
  return date === null ? null : absoluteFor(date, locale, timeZone);
}

/**
 * Короткое время списков — «22.11 15:44» (год — только если не текущий). Полное время
 * показывайте в подсказке: компонент {@link DateTime} делает это сам.
 *
 * @param value момент времени: ISO-строка, миллисекунды эпохи или `Date`.
 * @param locale локаль форматирования; по умолчанию — единственная локаль панели.
 * @param now точка отсчёта для «текущего года»; по умолчанию `Date.now()`.
 * @returns отформатированная строка либо `null`, если дата невалидна.
 */
export function formatShort(
  value: string | number | Date,
  locale: string = INTL_LOCALE,
  now?: number,
): string | null {
  const date = toDate(value);
  return date === null ? null : shortFor(date, locale, now);
}

/**
 * Короткий день — «22.11» (год — только если не текущий, как в {@link formatShort}). Для подписей
 * диапазонов дней, где время не нужно.
 *
 * @param value момент времени: ISO-строка, миллисекунды эпохи или `Date`.
 * @param locale локаль форматирования; по умолчанию — единственная локаль панели.
 * @param now точка отсчёта для «текущего года»; по умолчанию `Date.now()`.
 * @param timeZone пояс, в котором берётся день (например `UTC`); по умолчанию — пояс браузера.
 * @returns отформатированная строка либо `null`, если дата невалидна.
 */
export function formatShortDay(
  value: string | number | Date,
  locale: string = INTL_LOCALE,
  now: number = Date.now(),
  timeZone?: string,
): string | null {
  const date = toDate(value);
  if (date === null) return null;
  const formatter = cachedFormatter(
    shortDayFormatters,
    `${locale}|${timeZone ?? ''}`,
    { day: '2-digit', month: '2-digit', year: 'numeric', ...(timeZone ? { timeZone } : {}) },
    locale,
  );
  const parts = formatter.formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value ?? '';
  const nowYear = formatter.formatToParts(now).find((item) => item.type === 'year')?.value;
  const day = `${part('day')}.${part('month')}`;
  return nowYear === part('year') ? day : `${day}.${part('year')}`;
}

/**
 * Время суток в едином формате панели — ЧЧ:ММ:СС.
 *
 * @param value момент времени: ISO-строка, миллисекунды эпохи или `Date`.
 * @param locale локаль форматирования; по умолчанию — единственная локаль панели.
 * @returns отформатированную строку либо `null`, если дата невалидна.
 */
export function formatClock(
  value: string | number | Date,
  locale: string = INTL_LOCALE,
): string | null {
  const date = toDate(value);
  return date === null
    ? null
    : cachedFormatter(clockFormatters, locale, CLOCK_OPTIONS).format(date);
}

/**
 * Относительное время: «только что», секунды, минуты, часы, дни.
 *
 * Единица выбирается по последней целиком прошедшей: 59 с — секунды, 60 с —
 * минуты, 59 мин — минуты, 60 мин — часы, 23 ч — часы, 24 ч — дни.
 *
 * @param value момент времени: ISO-строка, миллисекунды эпохи или `Date`.
 * @param now точка отсчёта в миллисекундах эпохи.
 * @param labels тексты для каждой единицы.
 * @returns строку либо `null`, если дата невалидна.
 */
export function formatRelative(
  value: string | number | Date,
  now: number,
  labels: RelativeLabels,
): string | null {
  const date = toDate(value);
  return date === null ? null : relativeFor(date, now, labels);
}

type DateTimeBaseProps = {
  /** Пустое значение (`null`, `undefined`, `''`) показывается как `fallback`. */
  value: string | number | Date | null | undefined;
  /** Локаль форматирования; по умолчанию — единственная локаль панели. */
  locale?: string;
  /** Точка отсчёта для относительного режима; по умолчанию `Date.now()`. */
  now?: number;
  /** Что показать вместо невалидной даты. */
  fallback?: string;
  className?: string;
};

/*
 * Тексты нужны ровно тем режимам, которые их печатают. Объединение вместо
 * необязательного поля: `mode="relative"` без словаря — ошибка типизации, а
 * не пустая строка на экране.
 */
type DateTimeModeProps =
  | { mode?: 'absolute' | 'clock'; relativeLabels?: RelativeLabels }
  | { mode: 'relative' | 'both'; relativeLabels: RelativeLabels };

export type DateTimeProps = DateTimeBaseProps & DateTimeModeProps;

/**
 * Момент времени в разметке: `<time>` с машинночитаемым `dateTime`, коротким «22.11 15:44»
 * на экране и полным абсолютным значением во всплывающей подсказке при любом режиме.
 *
 * Относительное время отвечает «давно ли», абсолютное в подсказке — «когда именно».
 */
export function DateTime(props: DateTimeProps) {
  const {
    value,
    locale = INTL_LOCALE,
    mode = 'absolute',
    relativeLabels,
    now,
    fallback = '—',
    className,
  } = props;

  const date = value === null || value === undefined || value === '' ? null : toDate(value);
  // `<time>` без корректного `dateTime` хуже его отсутствия: машина прочтёт
  // мусор как дату. Невалидное значение остаётся обычным текстом.
  if (date === null) return <span className={className}>{fallback}</span>;

  const absolute = absoluteFor(date, locale);
  // На экране — короткое «22.11 15:44», полное значение с секундами и UTC — в подсказке.
  const short = shortFor(date, locale, now);
  // §1.2: в подсказке полное значение с UTC — как у `LocalTime`. Если пояс
  // зрителя и есть UTC, второй раз то же время не повторяем.
  const utc = absoluteFor(date, locale, 'UTC');
  const title = absolute === utc ? `${utc} UTC` : `${absolute} · ${utc} UTC`;
  const relative =
    mode !== 'absolute' && relativeLabels
      ? relativeFor(date, now ?? Date.now(), relativeLabels)
      : null;

  return (
    <time
      dateTime={date.toISOString()}
      title={title}
      // «22.11 15:44» — одна единица: в узкой колонке время не уезжает на вторую строку.
      className={className ? `whitespace-nowrap ${className}` : 'whitespace-nowrap'}
      // Время на сервере и в браузере считается в разных часовых поясах и в
      // разные миллисекунды, поэтому расхождение текста здесь ожидаемо.
      suppressHydrationWarning
    >
      {mode === 'clock'
        ? cachedFormatter(clockFormatters, locale, CLOCK_OPTIONS).format(date)
        : (relative ?? short)}
      {/* Пробел настоящим текстом, а не отступом: без него скопированная
          строка и синтезированная речь слипаются в «ч:222.08.2026». */}
      {mode === 'both' && relative !== null && <span className="text-ink-3"> {short}</span>}
    </time>
  );
}
