'use client';

import type { FormEvent, ReactNode } from 'react';
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from '@/components/shadcn/drawer';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/shadcn/sheet';
import { Button } from '@/components/ui/Button';
import { useMediaQuery } from '@/lib/use-media-query';

const PHONE = '(max-width: 767px)';

/**
 * Создание и правка записи реестра — шаблон «Реестр» (спека редизайна §1.5, решение 4a).
 *
 * На desktop — `Sheet` справа шириной 440px поверх затемнённой, но видимой таблицы; на телефоне —
 * `Drawer` снизу с той же формой. Внизу «Отмена» и primary с глаголом («Создать правило»).
 * Форма — `children`; отправка идёт через `onSubmit`, поэтому Enter в поле работает как обычно.
 *
 * @param open Открыт ли лист.
 * @param onOpenChange Закрытие по фону, Esc или «Отмене».
 * @param title Заголовок: «Новое правило», «Правило: …».
 * @param description Одна строка пояснения.
 * @param submitLabel Глагол действия.
 * @param cancelLabel Подпись «Отмена».
 * @param onSubmit Отправка формы.
 * @param submitting Идёт сохранение: кнопка в `loading`, ширина не меняется.
 * @param submitDisabled Форма ещё не готова к отправке.
 * @param dismissible `false` — Esc, щелчок мимо и свайп не закрывают лист (в форме набранная
 *   работа); закрывают «Отмена» и ✕.
 */
export function EntitySheet({
  open,
  onOpenChange,
  title,
  description,
  submitLabel,
  cancelLabel,
  onSubmit,
  submitting = false,
  submitDisabled = false,
  dismissible = true,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  submitLabel: string;
  cancelLabel: string;
  onSubmit: () => void;
  submitting?: boolean;
  submitDisabled?: boolean;
  dismissible?: boolean;
  children: ReactNode;
}) {
  const phone = useMediaQuery(PHONE, false);
  const handleOpenChange = (next: boolean, details?: { reason?: string }) => {
    if (!next && !dismissible && details?.reason !== 'close-press') return;
    onOpenChange(next);
  };
  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!submitting && !submitDisabled) onSubmit();
  };
  const footer = (
    <>
      <Button
        type="button"
        variant="secondary"
        onClick={() => onOpenChange(false)}
        disabled={submitting}
      >
        {cancelLabel}
      </Button>
      <Button type="submit" variant="primary" loading={submitting} disabled={submitDisabled}>
        {submitLabel}
      </Button>
    </>
  );

  if (phone) {
    return (
      <Drawer open={open} onOpenChange={handleOpenChange}>
        <DrawerContent className="max-h-[92dvh]">
          <form onSubmit={handleSubmit} className="flex min-h-0 flex-col">
            <DrawerHeader>
              <DrawerTitle>{title}</DrawerTitle>
              {description && <DrawerDescription>{description}</DrawerDescription>}
            </DrawerHeader>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4">{children}</div>
            <DrawerFooter className="flex-row justify-end">{footer}</DrawerFooter>
          </form>
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <Sheet open={open} onOpenChange={handleOpenChange}>
      <SheetContent
        side="right"
        className="w-[440px] gap-0 data-[side=right]:sm:max-w-[440px]"
        // §1.5: затемнение 50% без размытия — таблица под панелью должна оставаться читаемой.
        overlayClassName="bg-black/50 supports-backdrop-filter:backdrop-blur-none"
      >
        <form onSubmit={handleSubmit} className="flex h-full min-h-0 flex-col">
          <SheetHeader className="border-b border-line">
            <SheetTitle>{title}</SheetTitle>
            {description && <SheetDescription>{description}</SheetDescription>}
          </SheetHeader>
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">{children}</div>
          <SheetFooter className="flex-row justify-end border-t border-line">{footer}</SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
