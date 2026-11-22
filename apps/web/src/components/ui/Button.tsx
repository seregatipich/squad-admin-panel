'use client';

import Link from 'next/link';
import type { ButtonHTMLAttributes, ComponentProps, ReactNode } from 'react';
import { Spinner } from './Spinner';

/** Роль действия. Цвет здесь означает намерение, а не украшение (дизайн-система, §5). */
export type ButtonVariant =
  | 'primary'
  | 'secondary'
  | 'ghost'
  | 'destructive'
  | 'success'
  | 'plain'
  | 'warning'
  | 'info'
  | 'dangerSolid';

/**
 * Высота элемента управления: `md` — 32px, `sm` — 28px (дизайн-система, §6),
 * `lg` — 44px: крупная цель нажатия для главных действий и тач-экранов.
 */
type ButtonSize = 'sm' | 'md' | 'lg';

/**
 * Классы перечислены целиком, а не собраны из кусков (`text-${size}`): сканер
 * Tailwind 4 читает исходники как текст и не видит имён, склеенных в рантайме.
 */
const BASE =
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-ctl font-medium transition-colors duration-150 disabled:pointer-events-none disabled:opacity-40';

/**
 * На тач-экране (`pointer: coarse`) цель нажатия не меньше 40px (решение 4a спеки редизайна):
 * палец промахивается по 28–32px, а мышь — нет, поэтому плотность desktop не трогаем.
 */
const SIZE: Record<ButtonSize, string> = {
  lg: 'h-11 px-4 text-sm',
  md: 'h-8 px-3 text-xs pointer-coarse:h-10',
  sm: 'h-7 px-2.5 text-2xs pointer-coarse:h-10',
};

/**
 * У текстовой кнопки нет фона, и штатные боковые поля отодвинули бы её от
 * соседнего текста на пустоту — поэтому поля уже, а высота цели нажатия
 * остаётся прежней.
 */
const PLAIN_SIZE: Record<ButtonSize, string> = {
  lg: 'h-11 px-2 text-sm',
  md: 'h-8 px-1.5 text-xs pointer-coarse:h-10',
  sm: 'h-7 px-1 text-2xs pointer-coarse:h-10',
};

const VARIANT: Record<ButtonVariant, string> = {
  // Disabled primary is a neutral plate, not a dimmed green one that reads as active (spec §1.5).
  primary:
    'bg-accent text-bg hover:brightness-110 disabled:bg-raised disabled:text-ink-4 disabled:opacity-100',
  secondary: 'border border-line-2 bg-transparent text-ink hover:bg-raised',
  ghost: 'text-ink-2 hover:bg-raised hover:text-ink',
  // Danger is a red outline and red text; the fill appears only on hover /
  // press, i.e. at the moment of commitment.
  destructive: 'border border-crit/60 bg-transparent text-crit-ink hover:bg-crit hover:text-ink',
  success: 'border border-good/50 bg-transparent text-good-ink hover:bg-good/15',
  plain: 'text-accent hover:brightness-110',
  // Тонированные роли для крупных кнопок модерации: цвет сразу говорит, что
  // делает кнопка (жёлтый — предупреждение, синий — коммуникация, красный — бан).
  warning: 'border border-warn/50 bg-warn/15 text-warn-ink hover:bg-warn/25',
  info: 'border border-accent/50 bg-accent/15 text-ink hover:bg-accent/25',
  dangerSolid: 'border border-crit bg-crit text-ink hover:brightness-110',
};

function cx(...parts: Array<string | false | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

interface ButtonStyle {
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
  className?: string | undefined;
}

/**
 * Классы {@link Button} для элемента, который не может быть ни кнопкой, ни
 * `next/link` (например, `<a>` с полной навигацией внутри нативного
 * `<dialog>`): вид остаётся единым без копии классов.
 */
export function buttonClassName({
  variant = 'secondary',
  size = 'md',
  fullWidth = false,
  className,
}: ButtonStyle = {}): string {
  return cx(
    BASE,
    variant === 'plain' ? PLAIN_SIZE[size] : SIZE[size],
    VARIANT[variant],
    fullWidth && 'w-full',
    className,
  );
}

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> &
  ButtonStyle & {
    /** Действие выполняется: кнопка блокируется, но остаётся на своём месте. */
    loading?: boolean;
  };

/**
 * Кнопка панели.
 *
 * Единственный источник размеров и вариантов действия — раздел 6 дизайн-системы; примитив
 * не знает про словарь переводов.
 *
 * @param variant Роль действия. `destructive` — только необратимое разрушение
 *   данных; «Отмена» и «Удалить фильтр» — это `secondary` (§5). `success` —
 *   переход в режим, разрешающий правку: действие утвердительное, но не
 *   основное действие формы, поэтому оно не занимает `primary`.
 * @param size Высота: `md` (32px) или `sm` (28px).
 * @param loading Пока `true`, кнопка получает `disabled` и `aria-busy`, а
 *   слева появляется индикатор. Содержимое не подменяется — оператор видит,
 *   что именно выполняется.
 * @param fullWidth Растянуть на ширину контейнера (подвал формы на узком экране).
 */
export function Button({
  variant = 'secondary',
  size = 'md',
  loading = false,
  fullWidth = false,
  type = 'button',
  disabled = false,
  className,
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={buttonClassName({ variant, size, fullWidth, className })}
      {...rest}
    >
      {loading && <Spinner />}
      {children}
    </button>
  );
}

export type ButtonLinkProps = ComponentProps<typeof Link> & ButtonStyle;

/**
 * Ссылка, выглядящая как {@link Button}.
 *
 * Переход — навигация, поэтому настоящий `<a>` (средняя кнопка, новая вкладка, предзагрузка
 * Next); `as` у `Button` нет намеренно. Состояния `loading` нет.
 */
export function ButtonLink({
  variant = 'secondary',
  size = 'md',
  fullWidth = false,
  className,
  children,
  ...rest
}: ButtonLinkProps) {
  return (
    <Link
      className={buttonClassName({
        variant,
        size,
        fullWidth,
        className: cx('no-underline', className),
      })}
      {...rest}
    >
      {children}
    </Link>
  );
}

/** Высота кнопки-значка. Про `sm` см. JSDoc {@link IconButton}. */
export type IconButtonSize = 'sm' | 'md';

const ICON_SIZE: Record<IconButtonSize, string> = {
  md: 'h-7 w-7 pointer-coarse:h-10 pointer-coarse:w-10',
  sm: 'h-6 w-6 pointer-coarse:h-10 pointer-coarse:w-10',
};

const ICON_TONE = {
  default: 'text-ink-2 hover:bg-raised hover:text-ink',
  destructive: 'text-ink-3 hover:bg-crit/15 hover:text-crit',
} as const;

export type IconButtonProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'aria-label' | 'title' | 'children'
> & {
  icon: ReactNode;
  /** Доступное имя. Обязательно: значок сам по себе ничего не сообщает. */
  label: string;
  size?: IconButtonSize;
  tone?: 'default' | 'destructive';
};

/**
 * Кнопка-значок: только графика, подпись живёт в `aria-label` и `title`.
 *
 * `label` обязателен по типу: без доступного имени кнопка невидима для скринридера (§6).
 *
 * @param icon Содержимое кнопки — значок; сам он скрыт от скринридера именем кнопки.
 * @param label Что делает кнопка. Уходит и в `aria-label`, и в `title`.
 * @param size `md` — 28×28px, нижняя граница цели нажатия для указателя (HIG
 *   для macOS). `sm` — 24×24px, и он **разрешён только внутри строки таблицы**,
 *   где строка высотой 36px не вмещает 28px с полями, а сама строка уже
 *   является крупной целью наведения. Везде, кроме строк таблицы, 24px — дефект.
 * @param tone `destructive` подкрашивает наведение в критический цвет; смысл
 *   всё равно несёт `label`, а не цвет (§5).
 */
export function IconButton({
  icon,
  label,
  size = 'md',
  tone = 'default',
  type = 'button',
  disabled = false,
  className,
  ...rest
}: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      disabled={disabled}
      className={cx(
        'grid place-items-center rounded-ctl transition-colors duration-150 disabled:pointer-events-none disabled:opacity-40',
        ICON_SIZE[size],
        ICON_TONE[tone],
        className,
      )}
      {...rest}
    >
      {icon}
    </button>
  );
}
