'use client';

import type { ReactNode } from 'react';
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from '@/components/shadcn/drawer';
import { Button, Checkbox, DateField, FieldRow, Select } from '@/components/ui';
import { toggleValue } from '@/lib/list-filters';

/**
 * Phone filter panel: a bottom `Drawer` (§1.9, ревью П3 W12), holding the same fields the list
 * pages show inline on wide screens. Fields apply as they change; «Готово» only closes the sheet.
 */
export function FilterDrawer({
  open,
  onClose,
  children,
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Drawer
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DrawerContent>
        <DrawerHeader className="flex-row items-center justify-between gap-2">
          <DrawerTitle>Фильтры</DrawerTitle>
          <DrawerClose
            aria-label="Закрыть фильтры"
            className="inline-flex size-10 items-center justify-center rounded-ctl text-ink-3 hover:text-ink"
          >
            <span aria-hidden="true">✕</span>
          </DrawerClose>
        </DrawerHeader>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 pb-2">{children}</div>
        <DrawerFooter className="pt-2">
          <Button variant="primary" onClick={onClose}>
            Готово
          </Button>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
}

/** Period select; the custom `from`/`to` day pickers appear for the `custom` preset. */
export function PeriodFields<P extends string>({
  presets,
  filters,
  onChange,
}: {
  presets: ReadonlyArray<{ value: P; label: string }>;
  filters: { preset: P; from: string; to: string };
  onChange: (partial: Partial<{ preset: P; from: string; to: string }>) => void;
}) {
  return (
    <>
      <FieldRow label="Период">
        <Select
          value={filters.preset}
          onChange={(event) => onChange({ preset: event.target.value as P })}
        >
          {presets.map((preset) => (
            <option key={preset.value} value={preset.value}>
              {preset.label}
            </option>
          ))}
        </Select>
      </FieldRow>

      {filters.preset === 'custom' ? (
        <div className="flex flex-col gap-2">
          <FieldRow label="С">
            <DateField value={filters.from} onChange={(from) => onChange({ from })} />
          </FieldRow>
          <FieldRow label="По">
            <DateField value={filters.to} onChange={(to) => onChange({ to })} />
          </FieldRow>
        </div>
      ) : null}
    </>
  );
}

/** Checkbox list of servers; `onChange` receives the whole new selection. */
export function ServerFilter({
  servers,
  selected,
  onChange,
}: {
  servers: Array<{ id: string; display_name: string | null; slug: string | null }>;
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  return (
    <div className="space-y-2">
      <p className="text-xs font-medium text-ink-2">Серверы</p>
      {servers.length === 0 ? (
        <p className="text-xs text-ink-3">Нет доступных серверов</p>
      ) : (
        <div className="max-h-48 space-y-1 overflow-y-auto rounded-ctl border border-line p-2">
          {servers.map((server) => {
            const active = selected.includes(server.id);
            return (
              <Checkbox
                key={server.id}
                label={server.display_name ?? server.slug ?? server.id.slice(0, 8)}
                checked={active}
                onChange={() => onChange(toggleValue(selected, server.id))}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * Footer of a paginated list: «Показать ещё» while there is another page,
 * otherwise `endLabel` (omit it to show nothing).
 */
export function LoadMoreFooter({
  hasMore,
  loadingMore,
  onLoadMore,
  endLabel,
  bordered = false,
}: {
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  endLabel?: string;
  /** Draws the divider and padding used when the footer sits inside a card. */
  bordered?: boolean;
}) {
  if (hasMore) {
    return (
      <div className={`flex justify-center${bordered ? ' border-t border-line p-3' : ''}`}>
        <Button onClick={onLoadMore} loading={loadingMore}>
          Показать ещё
        </Button>
      </div>
    );
  }
  if (!endLabel) return null;
  return (
    <p
      className={`text-center text-xs text-ink-3 ${bordered ? 'border-t border-line p-3' : 'py-2'}`}
    >
      {endLabel}
    </p>
  );
}
