'use client';

import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { IconButton } from './Button';
import { CloseIcon } from './icons';

/** Ширина окна: `sm` — 420px, `md` — 560px, `lg` — 860px, `xl` — 1040px, `2xl` — 1280px (дизайн-система, §7). */
export type ModalSize = 'sm' | 'md' | 'lg' | 'xl' | '2xl';

/**
 * Классы перечислены целиком, а не собраны из кусков (`max-w-[${w}px]`): сканер
 * Tailwind 4 читает исходники как текст и не видит имён, склеенных в рантайме.
 */
const SIZE: Record<ModalSize, string> = {
  sm: 'max-w-[420px]',
  md: 'max-w-[560px]',
  lg: 'max-w-[860px]',
  xl: 'max-w-[1040px]',
  '2xl': 'max-w-[1280px]',
};

export type ModalProps = {
  /** Окно открыто. Состояние живёт снаружи: примитив полностью управляемый. */
  open: boolean;
  /** Оператор попросил закрыть окно: Escape, крестик, клик по подложке. */
  onClose: () => void;
  title: string;
  description?: string;
  size?: ModalSize;
  /** Позиция: `center` — обычное окно по центру, `end` — панель,
   *  выдвигающаяся от правого края на всю высоту экрана. */
  position?: 'center' | 'end';
  /** Кнопки действия. Подтверждающая — последней в списке (§6). */
  footer?: ReactNode;
  children?: ReactNode;
  /** Доступное имя крестика закрытия. */
  closeLabel: string;
  /** См. JSDoc {@link Modal}: закрытие по Escape и клику по подложке. */
  dismissible?: boolean;
  /** На узком экране (`max-sm`) окно на весь вьюпорт; только при `position="center"`. */
  mobileFullscreen?: boolean | 'fill';
};

/**
 * Модальное окно поверх нативного `<dialog>`.
 *
 * Нативный `<dialog>` даёт фокус-ловушку, верхний слой (без борьбы за `z-index`), `::backdrop` и Escape;
 * рукописная модалка из `<div>` повторяет это приблизительно.
 *
 * Окно управляемое: `open` только приказывает браузеру открыть или закрыть
 * диалог, а закрытие всегда идёт через `onClose` и обновление состояния
 * снаружи. `onClose` вызывается **один раз на каждый жест** оператора (Escape,
 * крестик, клик по подложке), хотя браузер на Escape может прислать подряд
 * `cancel` и `close`. Владелец вправе проигнорировать вызов (например, пока
 * идёт операция): окно остаётся открытым, а следующий жест снова дойдёт до
 * `onClose`. Если браузер всё же закрыл диалог сам при `open = true`,
 * примитив открывает его снова.
 *
 * @param dismissible Разрешить закрытие Escape и кликом по подложке. Ставьте `false` при несохранённых
 *   данных или необратимой операции; крестик и кнопки подвала остаются.
 * @param position `end` превращает окно в drawer (прижат к правому краю на всю высоту, на телефоне — весь
 *   экран, `size` задаёт потолок ширины); меняются геометрия и анимация (`data-position` читают keyframes).
 * @param mobileFullscreen На телефоне центрированное окно занимает весь экран. `true` — тело
 *   прокручивается, подвал прилипает к низу (формы); `'fill'` — тело без своей прокрутки, его
 *   колонку заполняет и прокручивает содержимое (командная панель со списком).
 * @param footer Ряд кнопок под содержимым; подтверждающая кнопка идёт
 *   последней, потому что HIG ставит её справа.
 * @param closeLabel Подпись крестика; текст приходит пропсами.
 */
export function Modal({
  open,
  onClose,
  title,
  description,
  size = 'md',
  position = 'center',
  footer,
  children,
  closeLabel,
  dismissible = true,
  mobileFullscreen = false,
}: ModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  /** Последнее значение `open`, видимое нативным обработчикам: отличает `close` после закрытия пропом от закрытия браузером. */
  const openRef = useRef(open);

  /** Этот `cancel` не удалось отменить: следом придёт `close` того же Escape, владельца нельзя уведомить дважды. */
  const escapeReportedRef = useRef(false);

  /** Счётчик нативных закрытий при `open = true`: его смена перезапускает синхронизацию и снова открывает окно, если владелец отклонил закрытие. */
  const [nativeCloseCount, setNativeCloseCount] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: nativeCloseCount is a deliberate re-sync trigger, not read in the effect body
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    openRef.current = open;
    // `showModal()` на открытом диалоге и `close()` на закрытом бросают
    // InvalidStateError, поэтому состояние элемента проверяется до вызова.
    if (open) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open, nativeCloseCount]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    // Окно управляемое: браузер его сам не закрывает, закрывает только проп.
    // Поэтому своего флага «уже уведомили» у примитива нет — каждый жест
    // оператора доходит до `onClose`, даже если прошлый владелец отклонил.
    const handleCancel = (event: Event) => {
      event.preventDefault();
      // Chrome не даёт отменить повторный Escape без активации пользователя.
      escapeReportedRef.current = !event.defaultPrevented;
      if (dismissible) onClose();
    };
    const handleNativeClose = () => {
      const escapeReported = escapeReportedRef.current;
      escapeReportedRef.current = false;
      if (!openRef.current) return;
      if (!escapeReported && dismissible) onClose();
      setNativeCloseCount((count) => count + 1);
    };

    // Клик по `::backdrop` приходит на сам `<dialog>`: отдельного узла у
    // подложки нет. Панель занимает элемент целиком (`p-0`), поэтому
    // `target === dialog` случается только за её пределами.
    // Выделение текста, начатое в панели и законченное над подложкой, тоже
    // порождает `click` на `<dialog>`, поэтому нажатие внутри панели
    // запоминается и такой `click` за закрытие не считается.
    let pressStartedInPanel = false;
    const handlePress = (event: Event) => {
      pressStartedInPanel = event.target !== dialog;
    };
    const handleSurfaceClick = (event: Event) => {
      const startedInPanel = pressStartedInPanel;
      pressStartedInPanel = false;
      if (!dismissible || event.target !== dialog || startedInPanel) return;
      onClose();
    };

    // События `cancel` и `close` не всплывают, поэтому все слушатели
    // висят на самом элементе, а не приходят пропсами React.
    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('close', handleNativeClose);
    dialog.addEventListener('mousedown', handlePress);
    dialog.addEventListener('click', handleSurfaceClick);
    return () => {
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('close', handleNativeClose);
      dialog.removeEventListener('mousedown', handlePress);
      dialog.removeEventListener('click', handleSurfaceClick);
    };
  }, [dismissible, onClose]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      // `m-auto h-fit` возвращают окну центр: сброс Tailwind обнуляет поля, а при `inset: 0` и
      // `height: auto` элемент растягивается на всю высоту и липнет к левому верхнему углу.
      // `open:flex`, а не `flex`: безусловный `display: flex` перебил бы `display: none` закрытого
      // `<dialog>`, и закрытые окна (по одному на строку таблицы) рисовались бы в потоке.
      // `w-[calc(100%-1rem)]`, а не `w-full`: в верхнем слое 100% равен вьюпорту, и на телефоне
      // панель упиралась бы в края; на десктопе ширину ограничивает max-w-* из SIZE.
      // `data-position` — точка входа анимации появления в globals.css.
      // `text-left`: окно из ячейки таблицы (`<Td align="right">`, «Восстановить» в «Бэкапах») иначе
      // наследует `text-right`, и текст окна прижимается вправо. Портал не нужен: окно и так в
      // верхнем слое (`showModal()`), а перенос в body разорвал бы окна внутри `<form>`.
      // У панели `m-0 ml-auto h-dvh`: поля слева auto прижимают её к правому
      // краю, а фиксированная высота убирает вертикальное центрирование.
      data-position={position}
      className={`overflow-hidden open:flex open:flex-col ${SIZE[size]} bg-surface p-0 text-left text-ink shadow-xl backdrop:bg-black/60 ${
        position === 'end'
          ? 'm-0 ml-auto h-dvh max-h-dvh w-full rounded-none border-0 border-l border-line-2'
          : `m-auto h-fit max-h-[calc(100dvh-2rem)] w-[calc(100%-1rem)] rounded-card border border-line-2${
              mobileFullscreen
                ? ' max-sm:m-0 max-sm:h-dvh max-sm:max-h-dvh max-sm:w-full max-sm:max-w-none max-sm:rounded-none max-sm:border-0'
                : ''
            }`
      }`}
    >
      <div className="flex shrink-0 items-start justify-between gap-3 border-b border-line px-4 py-3">
        <div className="min-w-0">
          <h2 id={titleId} className="text-[13px] font-semibold text-ink">
            {title}
          </h2>
          {description && (
            <p id={descriptionId} className="mt-1 text-xs text-ink-3">
              {description}
            </p>
          )}
        </div>
        <IconButton
          icon={<CloseIcon className="size-3.5" />}
          label={closeLabel}
          onClick={onClose}
          className="-mr-1 shrink-0"
        />
      </div>

      {/* Единственная область прокрутки окна. Раньше тело несло собственный
          `max-h-[70vh]`, а окно — свою высоту, и на высоком содержимом рядом
          оказывались две полосы прокрутки: сначала внешняя у диалога, потом
          внутренняя у тела. Теперь высоту ограничивает сам диалог, а тело
          забирает остаток колонки и прокручивается одно. */}
      <div
        className={`min-h-0 flex-1 overflow-y-auto px-4 py-4${
          // Формы прокручиваются телом (ревью П5 B1): с `overflow-hidden` поля ниже экрана были
          // недостижимы. Без прокрутки тела — только `'fill'`, где прокручивает само содержимое.
          mobileFullscreen === 'fill' && position === 'center'
            ? ' max-sm:flex max-sm:flex-col max-sm:overflow-hidden'
            : ''
        }`}
      >
        {children}
      </div>

      {footer && (
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-line px-4 py-3">
          {footer}
        </div>
      )}
    </dialog>
  );
}
