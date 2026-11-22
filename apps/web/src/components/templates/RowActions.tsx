'use client';

import { MoreHorizontal } from 'lucide-react';
import Link from 'next/link';
import { type ReactNode, useState } from 'react';
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from '@/components/shadcn/drawer';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/shadcn/dropdown-menu';
import { useMediaQuery } from '@/lib/use-media-query';

/** Одно действие над записью: переход по ссылке или обработчик. */
export type RowAction = {
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
  /** Необратимое или карающее действие: красный пункт, всегда внизу списка (спека §1.2). */
  destructive?: boolean;
} & ({ href: string; onSelect?: undefined } | { onSelect: () => void; href?: undefined });

/** Ниже md действия открываются `Drawer` снизу, как в остальном мобильном интерфейсе (§1.7). */
const PHONE = '(max-width: 767px)';

/**
 * Меню «⋯» действий строки — шаблон «Список / таблица» (спека редизайна §1.3).
 *
 * На desktop это `DropdownMenu`, на телефоне — `Drawer` снизу с заголовком-сущностью и отдельной
 * «Отменой». Деструктивные пункты всегда идут последними, после разделителя, чтобы их не задели
 * по пути к обычным. Кнопок в самой строке не добавляем: главное действие страницы, если оно
 * есть, ставится рядом отдельно.
 *
 * @param actions Действия строки; пустой список — кнопки нет вовсе.
 * @param label Доступное имя кнопки, например «Действия: [VDV] Волк».
 * @param title Заголовок мобильного `Drawer` — кого касаются действия.
 * @param cancelLabel Подпись «Отмена» в `Drawer`.
 */
export function RowActions({
  actions,
  label,
  title,
  cancelLabel,
}: {
  actions: readonly RowAction[];
  label: string;
  title: string;
  cancelLabel: string;
}) {
  const phone = useMediaQuery(PHONE, false);
  const [open, setOpen] = useState(false);
  if (actions.length === 0) return null;

  const regular = actions.filter((action) => !action.destructive);
  const destructive = actions.filter((action) => action.destructive);

  const trigger = (
    <span className="grid size-7 place-items-center rounded-ctl text-ink-3 transition-colors duration-150 hover:bg-raised hover:text-ink pointer-coarse:size-10">
      <MoreHorizontal aria-hidden="true" className="size-4" />
    </span>
  );

  if (phone) {
    return (
      <Drawer open={open} onOpenChange={setOpen}>
        <button
          type="button"
          aria-label={label}
          title={label}
          onClick={() => setOpen(true)}
          className="rounded-ctl"
        >
          {trigger}
        </button>
        <DrawerContent>
          <DrawerHeader>
            <DrawerTitle>{title}</DrawerTitle>
          </DrawerHeader>
          <div className="flex flex-col px-2">
            {[...regular, ...destructive].map((action, index) => (
              <SheetAction
                key={`${action.label}-${index}`}
                action={action}
                onDone={() => setOpen(false)}
                separated={action.destructive === true && index === regular.length && index > 0}
              />
            ))}
          </div>
          <DrawerFooter>
            <DrawerClose className="h-10 rounded-ctl border border-line-2 text-sm text-ink">
              {cancelLabel}
            </DrawerClose>
          </DrawerFooter>
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label={label} title={label} className="rounded-ctl">
        {trigger}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-44">
        {regular.map((action, index) => (
          <MenuAction key={`${action.label}-${index}`} action={action} />
        ))}
        {regular.length > 0 && destructive.length > 0 && <DropdownMenuSeparator />}
        {destructive.map((action, index) => (
          <MenuAction key={`${action.label}-${index}`} action={action} />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function MenuAction({ action }: { action: RowAction }) {
  const variant = action.destructive ? 'destructive' : 'default';
  if (action.href !== undefined) {
    return (
      <DropdownMenuItem
        variant={variant}
        disabled={action.disabled}
        render={<Link href={action.href} />}
      >
        {action.icon}
        {action.label}
      </DropdownMenuItem>
    );
  }
  return (
    <DropdownMenuItem variant={variant} disabled={action.disabled} onClick={action.onSelect}>
      {action.icon}
      {action.label}
    </DropdownMenuItem>
  );
}

function SheetAction({
  action,
  onDone,
  separated,
}: {
  action: RowAction;
  onDone: () => void;
  separated: boolean;
}) {
  const className = `flex h-11 items-center gap-2 rounded-ctl px-3 text-left text-sm no-underline hover:bg-raised disabled:opacity-40 [&_svg]:size-4 ${
    action.destructive ? 'text-crit-ink' : 'text-ink'
  } ${separated ? 'mt-1 border-t border-line pt-1' : ''}`;
  if (action.href !== undefined) {
    return (
      <Link href={action.href} className={className} onClick={onDone}>
        {action.icon}
        {action.label}
      </Link>
    );
  }
  return (
    <button
      type="button"
      className={className}
      disabled={action.disabled}
      onClick={() => {
        onDone();
        action.onSelect();
      }}
    >
      {action.icon}
      {action.label}
    </button>
  );
}
