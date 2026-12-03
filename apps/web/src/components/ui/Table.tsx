'use client';

import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { SortAscIcon, SortDescIcon, SortIcon } from './icons';

/** Горизонтальное выравнивание ячейки — заголовка или тела. */
export type TableAlign = 'left' | 'right' | 'center';

/** Приглушённый тон строки, дублирующий состояние, названное в одной из ячеек. */
export type TableRowTone = 'default' | 'warn' | 'crit';

/** Направление сортировки колонки, по которой упорядочена таблица. */
export type SortDirection = 'asc' | 'desc';

/**
 * Явный класс на каждый вариант вместо интерполяции `text-${align}`: Tailwind 4
 * сканирует исходники как текст и никогда не видит имя класса, которое
 * собирается во время выполнения, — такого класса просто не окажется в стилях.
 */
const ALIGN: Record<TableAlign, string> = {
  left: 'text-left',
  right: 'text-right',
  center: 'text-center',
};

const JUSTIFY: Record<TableAlign, string> = {
  left: 'justify-start',
  right: 'justify-end',
  center: 'justify-center',
};

const ROW_TONE: Record<TableRowTone, string> = {
  default: '',
  warn: 'bg-warn/10',
  crit: 'bg-crit/10',
};

/** Типографика заголовка колонки из дизайн-системы, без отступов. */
const TH_TYPE = 'text-2xs font-medium uppercase tracking-[0.1em] text-ink-3 whitespace-nowrap';

function classes(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

/**
 * Таблица шире своей обёртки: тогда обёртка прокручивается вбок сама, а не растягивает страницу.
 * Пересчитывается при изменении размеров обёртки и таблицы (колонка ужалась, пришли строки).
 */
function useHorizontalOverflow(
  wrapperRef: RefObject<HTMLDivElement | null>,
  enabled: boolean,
): { overflows: boolean; moreRight: boolean } {
  const [overflows, setOverflows] = useState(false);
  const [moreRight, setMoreRight] = useState(false);
  useLayoutEffect(() => {
    const wrapper = wrapperRef.current;
    const table = wrapper?.firstElementChild;
    if (!enabled || !wrapper || !(table instanceof HTMLElement)) return;
    if (typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      // Блочная обёртка всегда шириной с колонку, даже когда таблица из неё вылезает.
      const over = table.offsetWidth > wrapper.clientWidth + 1;
      setOverflows(over);
      // Справа ещё есть колонки, пока обёртку не докрутили до конца: край затухает (ревью B4/W6).
      setMoreRight(over && wrapper.scrollLeft + wrapper.clientWidth < table.offsetWidth - 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(table);
    observer.observe(wrapper);
    wrapper.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer.disconnect();
      wrapper.removeEventListener('scroll', measure);
    };
  }, [wrapperRef, enabled]);
  return { overflows, moreRight };
}

/**
 * Широкая таблица на широком экране (review-pkg4 W3/Н3): своя область только вбок, по вертикали
 * прокручивается страница — без двойной прокрутки колесом. Блок с `overflow-x: auto` сам становится
 * опорой для `sticky`, поэтому шапка «липнет» к странице через сдвиг `--table-head-shift`, а полосу
 * прокрутки вбок дублирует липкая к низу окна полоса (`mirrorRef`), чтобы не искать её под таблицей.
 */
function usePageStickyHead(
  wrapperRef: RefObject<HTMLDivElement | null>,
  mirrorRef: RefObject<HTMLDivElement | null>,
  enabled: boolean,
): void {
  useEffect(() => {
    const wrapper = wrapperRef.current;
    const mirror = mirrorRef.current;
    const table = wrapper?.firstElementChild;
    if (!enabled || !wrapper || !(table instanceof HTMLElement)) return;
    let frame = 0;
    const place = () => {
      frame = 0;
      const head = table.querySelector('thead');
      const chrome =
        Number.parseFloat(getComputedStyle(wrapper).getPropertyValue('--chrome-h')) || 0;
      const rect = wrapper.getBoundingClientRect();
      const room = rect.height - (head?.offsetHeight ?? 0);
      const shift = Math.max(0, Math.min(chrome - rect.top, room));
      wrapper.style.setProperty('--table-head-shift', `${shift}px`);
      const spacer = mirror?.firstElementChild;
      if (spacer instanceof HTMLElement) spacer.style.width = `${table.offsetWidth}px`;
    };
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(place);
    };
    let syncing = false;
    const sync = (from: HTMLElement, to: HTMLElement) => () => {
      if (syncing) return;
      syncing = true;
      to.scrollLeft = from.scrollLeft;
      requestAnimationFrame(() => {
        syncing = false;
      });
    };
    const fromWrapper = mirror ? sync(wrapper, mirror) : null;
    const fromMirror = mirror ? sync(mirror, wrapper) : null;
    place();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    if (fromWrapper && fromMirror && mirror) {
      wrapper.addEventListener('scroll', fromWrapper, { passive: true });
      mirror.addEventListener('scroll', fromMirror, { passive: true });
    }
    return () => {
      if (frame !== 0) cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (fromWrapper && fromMirror && mirror) {
        wrapper.removeEventListener('scroll', fromWrapper);
        mirror.removeEventListener('scroll', fromMirror);
      }
      wrapper.style.removeProperty('--table-head-shift');
    };
  }, [wrapperRef, mirrorRef, enabled]);
}

/** Затухание правого края, пока за ним спрятаны колонки: признак прокрутки вбок, не зависящий от фона. */
const MORE_RIGHT_CUE =
  '[mask-image:linear-gradient(to_right,#000_calc(100%-3rem),transparent)] [-webkit-mask-image:linear-gradient(to_right,#000_calc(100%-3rem),transparent)]';

/**
 * Первая колонка таблицы, прокручиваемой вбок, остаётся на месте (§1.7 «всегда с закреплённой
 * первой колонкой»): по ней видно, чья это строка. Фон сплошной, иначе колонки проезжают под ней.
 */
const STICKY_FIRST_COLUMN =
  '[&_tr>*:first-child]:sticky [&_tr>*:first-child]:left-0 [&_tr>*:first-child]:z-10 [&_tr>*:first-child]:bg-surface [&_thead_tr>*:first-child]:z-30';

/**
 * Оболочка таблицы во всю ширину, набранной базовым кеглем 13px. Уже 1024px (телефон,
 * планшет) обёртка прокручивается вбок, чтобы таблица с `min-w-[…]` не делала страницу шире экрана.
 *
 * Это тонкие обёртки над нативными элементами, а не декларативный `<DataTable columns={…} />`: у каждой из десятков
 * таблиц своя отрисовка ячеек, строки-ссылки и массовая выборка, а страницы переводятся на дизайн-систему по одной.
 *
 * **Строка, которая ведёт куда-то, кладёт настоящий `<a>` в первую ячейку и никогда не вешает `onClick` на `<tr>`:**
 * иначе не работают средняя кнопка, Cmd/Ctrl+клик, «копировать адрес ссылки», клавиатура, а скринридер не объявляет переход.
 *
 * `dense` сжимает ритм через варианты по потомкам, а не через контекст, чтобы достать до ячеек, отрисованных
 * вызывающим кодом.
 */
export function Table({
  dense = false,
  layout = 'auto',
  maxHeight,
  ariaLabel,
  className,
  children,
}: {
  /** Меняет высоту строки на число строк в экране — журналы и аудит. */
  dense?: boolean;
  /** `fixed` заставляет колонки слушаться `width`, а не содержимого. */
  layout?: 'auto' | 'fixed';
  /**
   * Собственная область прокрутки таблицы, например `'60vh'`: шапка прилипает к её верхнему краю, а не к окну.
   * Промежуточного варианта нет: блок с `overflow-x: auto` вычисляет `overflow-y` тоже в `auto`, и `sticky`
   * внутри него не сработает от прокрутки страницы.
   */
  maxHeight?: string;
  /** Доступное имя таблицы; обязательно, если её не называет видимая подпись. */
  ariaLabel?: string;
  className?: string;
  children?: ReactNode;
}) {
  const scrolls = maxHeight !== undefined;
  const wrapperRef = useRef<HTMLDivElement>(null);
  const { overflows, moreRight } = useHorizontalOverflow(wrapperRef, true);
  const mirrorRef = useRef<HTMLDivElement>(null);
  const wide = useWideScreen();
  const pageSticky = !scrolls && overflows && wide;
  usePageStickyHead(wrapperRef, mirrorRef, pageSticky);
  // A table in its own scroll area is a focusable named region: with nothing focusable past the
  // edge, the keyboard could not scroll to the hidden columns (recheck, condition 3).
  const ownScroller = scrolls || overflows;
  const wrapper = (
    <div
      ref={wrapperRef}
      style={scrolls ? ({ maxHeight, '--table-head-top': '0px' } as CSSProperties) : undefined}
      // Смещение прилипшей шапки публикуется переменной, а не пропсом: сама шапка не должна знать,
      // кто её прокручивает. Шире 1024px страница остаётся скроллером, и шапка липнет под панель
      // (`--chrome-h`). Ниже 1024px (телефон, планшет) обёртка прокручивается вбок, а блок с
      // `overflow-x: auto` становится скроллером и для `sticky`: смещение 48px от его же края
      // накрывало бы первую строку (BUG-1), поэтому там оно нулевое. Таблица, которая не влезла
      // в свою колонку и на широком экране, тоже получает свой скроллер, а не растягивает
      // страницу вбок (BUG-6). На широком экране по вертикали её прокручивает страница, шапка
      // сдвигается под панель, а полоса вбок липнет к низу окна (хвост BUG-4, W3/Н3).
      className={classes(
        scrolls
          ? 'overflow-auto'
          : overflows
            ? 'overflow-x-auto [--table-head-top:0px] lg:[scrollbar-width:none] lg:[&::-webkit-scrollbar]:hidden'
            : 'max-lg:overflow-x-auto [--table-head-top:var(--chrome-h)] max-lg:[--table-head-top:0px]',
        moreRight && MORE_RIGHT_CUE,
        overflows && STICKY_FIRST_COLUMN,
        ownScroller && 'focus-visible:outline-2 focus-visible:outline-accent',
      )}
      {...(ownScroller
        ? {
            role: 'region',
            tabIndex: 0,
            'aria-label': ariaLabel
              ? `${ariaLabel} — область прокрутки`
              : 'Таблица — область прокрутки',
          }
        : {})}
      data-overflow={overflows ? 'x' : undefined}
      data-more-right={moreRight ? '' : undefined}
    >
      <table
        aria-label={ariaLabel}
        data-slot="table"
        className={classes(
          'w-full text-[13px]',
          layout === 'fixed' ? 'table-fixed' : 'table-auto',
          dense && '[&_tr]:h-8 [&_th]:py-1 [&_td]:py-1 [&_th_button]:py-1',
          className,
        )}
      >
        {children}
      </table>
    </div>
  );
  if (!pageSticky) return wrapper;
  return (
    <>
      {wrapper}
      <div
        ref={mirrorRef}
        aria-hidden="true"
        data-table-scrollbar=""
        className="sticky bottom-0 z-20 overflow-x-auto overflow-y-hidden bg-surface"
      >
        <div className="h-px" />
      </div>
    </>
  );
}

/** Широкий экран (от 1024px): страница прокручивает таблицу по вертикали сама. */
function useWideScreen(): boolean {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(min-width: 1024px)');
    const update = () => setWide(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return wide;
}

/**
 * Группа строк шапки. По умолчанию прилипает: у доросшей до прокрутки таблицы названия колонок нужны и внизу.
 *
 * Смещение берётся из `--table-head-top`, которую задаёт {@link Table}: высота верхней панели у таблицы,
 * прокручиваемой со страницей, и ноль у таблицы с собственным скроллером (`sticky` считается от ближайшей
 * области прокрутки).
 *
 * Сплошной фон (`bg-surface`) нужен, чтобы строки тела не просвечивали сквозь шапку.
 */
export function TableHead({
  sticky = true,
  className,
  children,
}: {
  sticky?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <thead
      className={classes(
        sticky &&
          'sticky top-[var(--table-head-top,0px)] z-20 translate-y-[var(--table-head-shift,0px)] bg-surface',
        className,
      )}
    >
      {children}
    </thead>
  );
}

/** Группа строк тела: строки разделяются волосяной линией, а не тенью. */
export function TableBody({ className, children }: { className?: string; children?: ReactNode }) {
  return <tbody className={classes('divide-y divide-line', className)}>{children}</tbody>;
}

/**
 * Строка таблицы высотой 32px.
 *
 * `selected` и `tone` подкрашивают строку, но по правилу «никогда только цветом» вызывающий код дублирует смысл
 * словами: выделенная строка несёт флажок, строка `warn`/`crit` — ячейку состояния.
 */
export function TableRow({
  interactive = false,
  selected = false,
  tone = 'default',
  className,
  children,
}: {
  /** Помечает строку как ведущую куда-то — в паре со ссылкой в первой ячейке. */
  interactive?: boolean;
  selected?: boolean;
  tone?: TableRowTone;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <tr
      className={classes(
        'h-8 transition-colors duration-150',
        ROW_TONE[tone],
        interactive && 'hover:bg-raised',
        selected &&
          'bg-accent/[0.07] [&>td:first-child]:shadow-[inset_2px_0_0_var(--color-accent)]',
        className,
      )}
    >
      {children}
    </tr>
  );
}

/**
 * Заголовок колонки. Названия пишутся обычным регистром, в верхний их переводит CSS — скринридер читает слово, а не буквы.
 */
export function Th({
  align = 'left',
  width,
  scope = 'col',
  className,
  title,
  children,
}: {
  align?: TableAlign;
  /** Любая длина CSS; действует только вместе с `Table layout="fixed"`. */
  width?: string;
  scope?: 'col' | 'row' | 'colgroup' | 'rowgroup';
  className?: string;
  /** Нативная подсказка на наведение — например, что означает сокращённое название колонки. */
  title?: string;
  children?: ReactNode;
}) {
  return (
    <th
      scope={scope}
      style={width ? { width } : undefined}
      title={title}
      className={classes('border-b border-line px-3 py-2', TH_TYPE, ALIGN[align], className)}
    >
      {children}
    </th>
  );
}

/**
 * Заголовок колонки, который упорядочивает таблицу.
 *
 * Отступы ячейка отдаёт внутренней `<button>` (через `p-0!`, чтобы их не вернули переопределения `dense`):
 * нажимается весь заголовок, а кольцо фокуса обводит именно его.
 *
 * Направление объявляется тремя способами: `aria-sort` на ячейке, стрелка для зрячих и `directionText` в имени
 * кнопки. Текст обязателен: примитивы не обращаются к словарю переводов.
 *
 * Стрелку показывает только активная колонка; у остальных приглушённый двойной шеврон: сортируемость видна, но
 * не спорит с колонкой, которая задаёт порядок.
 *
 * `scope` здесь не настраивается: сортируемый заголовок строки бессмыслен —
 * сортируют колонку.
 */
export function SortableTh({
  sortKey,
  activeKey,
  direction,
  onSort,
  label,
  directionText,
  align = 'left',
  width,
  className,
  title,
}: {
  /** Идентификатор, который вернётся в {@link onSort}; совпадает с `activeKey` у активной колонки. */
  sortKey: string;
  /** Ключ, по которому таблица упорядочена сейчас, или `null`, если порядка нет. */
  activeKey: string | null;
  direction: SortDirection;
  onSort: (key: string) => void;
  label: ReactNode;
  /** Перевод для каждого направления, например `{ asc: 'по возрастанию', … }`. */
  directionText: Record<SortDirection, string>;
  align?: TableAlign;
  width?: string;
  className?: string;
  /** Нативная подсказка на наведение — например, что означает сокращённое название колонки. */
  title?: string;
}) {
  const active = activeKey === sortKey;

  return (
    <th
      scope="col"
      aria-sort={active ? (direction === 'asc' ? 'ascending' : 'descending') : 'none'}
      style={width ? { width } : undefined}
      title={title}
      className={classes('border-b border-line p-0!', TH_TYPE, ALIGN[align], className)}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={classes(
          'flex h-full w-full items-center gap-1 px-3 py-2 transition-colors hover:text-ink',
          JUSTIFY[align],
        )}
      >
        <span>{label}</span>
        {active ? (
          <>
            {direction === 'asc' ? <SortAscIcon /> : <SortDescIcon />}
            <span className="sr-only">{directionText[direction]}</span>
          </>
        ) : (
          <SortIcon className="size-4 text-ink-4" />
        )}
      </button>
    </th>
  );
}

/**
 * Ячейка тела таблицы.
 *
 * `numeric` — не синоним `align="right"`: он включает и `tabular-nums`, без которого цифры не выстроятся по
 * разряду. Поэтому `numeric` побеждает `align`.
 *
 * `truncate` нужна колонка известной ширины, обо что обрезать: применяйте его
 * вместе с `Table layout="fixed"` и `width` у соответствующего {@link Th}.
 */
export function Td({
  align = 'left',
  numeric = false,
  truncate = false,
  className,
  children,
}: {
  align?: TableAlign;
  numeric?: boolean;
  truncate?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <td
      className={classes(
        'px-3 py-1.5 align-middle',
        numeric ? 'text-right font-mono tabular-nums' : ALIGN[align],
        truncate && 'truncate',
        className,
      )}
    >
      {children}
    </td>
  );
}

/**
 * Описание таблицы, по умолчанию скрытое визуально.
 *
 * Подпись скрыта визуально (таблица лежит в `Card`, чья шапка её называет), но `<caption>` — единственный элемент,
 * который скринридер читает раньше первой строки: место для фразы о том, что за строки и как упорядочены.
 */
export function TableCaption({
  visible = false,
  className,
  children,
}: {
  /** Показывает подпись на экране, а не только для вспомогательных технологий. */
  visible?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <caption
      className={classes(visible ? 'px-3 py-2 text-left text-xs text-ink-3' : 'sr-only', className)}
    >
      {children}
    </caption>
  );
}
