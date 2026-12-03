'use client';

import type { ReactNode } from 'react';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/shadcn/sheet';
import { Button } from './Button';

/**
 * Нижний лист для телефона: ручка, заголовок и прокрутка внутри 85% высоты
 * экрана. Собрано на уже подключённом shadcn `sheet` (Base UI), без `vaul`.
 */
export function BottomSheet({
  open,
  onOpenChange,
  title,
  description,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        showCloseButton={false}
        className="max-h-[85dvh] gap-0 rounded-t-2xl border-line bg-surface p-0 text-ink"
      >
        <div className="flex justify-center pt-2" aria-hidden="true">
          <span className="h-1 w-10 rounded-full bg-line-2" />
        </div>
        <div className="flex items-start justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <SheetTitle className="text-base font-medium text-ink">{title}</SheetTitle>
            {description ? (
              <SheetDescription className="mt-0.5 text-sm text-ink-3">
                {description}
              </SheetDescription>
            ) : (
              <SheetDescription className="sr-only">{title}</SheetDescription>
            )}
          </div>
          <Button size="sm" onClick={() => onOpenChange(false)}>
            Закрыть
          </Button>
        </div>
        <div className="overflow-y-auto px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          {children}
        </div>
      </SheetContent>
    </Sheet>
  );
}
