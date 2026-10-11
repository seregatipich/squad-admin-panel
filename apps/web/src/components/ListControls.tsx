'use client';

import type { ReactNode } from 'react';
import { Button, Checkbox, FieldRow, Modal, Select, TextInput } from '@/components/ui';

/** Phone-sized drawer that holds the filter panel the list pages show inline on wide screens. */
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
    <Modal
      open={open}
      onClose={onClose}
      title="Фильтры"
      closeLabel="Закрыть фильтры"
      size="sm"
      footer={
        <Button variant="primary" onClick={onClose}>
          Готово
        </Button>
      }
    >
      {children}
    </Modal>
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
            <TextInput
              type="date"
              value={filters.from}
              onChange={(event) => onChange({ from: event.target.value })}
            />
          </FieldRow>
          <FieldRow label="По">
            <TextInput
              type="date"
              value={filters.to}
              onChange={(event) => onChange({ to: event.target.value })}
            />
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
                onChange={() =>
                  onChange(
                    active ? selected.filter((id) => id !== server.id) : [...selected, server.id],
                  )
                }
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
