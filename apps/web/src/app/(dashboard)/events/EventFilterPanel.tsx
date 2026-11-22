'use client';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/shadcn/popover';
import { Button, Card, Checkbox, ChevronDownIcon, DateField, Select } from '@/components/ui';
import { COMMON_DATE_PRESETS } from '@/lib/date-range';
import { type ServerOption, toggleValue } from '@/lib/list-filters';
import type { EventFilters } from './helpers';

/**
 * Filter controls of the events journal: event kinds, period, order and, unless the journal is
 * locked to one server, the servers.
 *
 * @param kinds Kind options derived from the loaded events.
 * @param lockedServerId Server the journal is locked to; hides the server selection.
 * @param onChange Called with the changed part of the filters.
 */
export function FilterPanel({
  filters,
  servers,
  kinds,
  lockedServerId,
  onChange,
}: {
  filters: EventFilters;
  servers: ServerOption[];
  kinds: Array<{ value: string; label: string }>;
  lockedServerId: string | undefined;
  onChange: (partial: Partial<EventFilters>) => void;
}) {
  return (
    <Card className="space-y-4">
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-ink-2">Тип события</span>
          {filters.kinds.length > 0 ? (
            <Button variant="plain" size="sm" onClick={() => onChange({ kinds: [] })}>
              Сбросить
            </Button>
          ) : null}
        </div>
        <div className="max-h-56 space-y-1 overflow-y-auto rounded-ctl border border-line p-1">
          {kinds.map((option) => (
            <Checkbox
              key={option.value}
              label={<span className="truncate">{option.label}</span>}
              checked={filters.kinds.includes(option.value)}
              onChange={() => onChange({ kinds: toggleValue(filters.kinds, option.value) })}
              className="px-1.5"
            />
          ))}
        </div>
      </div>

      <div className="space-y-1.5">
        <span className="block text-xs font-medium text-ink-2">Период</span>
        <Select
          aria-label="Период"
          value={filters.preset}
          onChange={(event) => onChange({ preset: event.target.value as EventFilters['preset'] })}
        >
          {COMMON_DATE_PRESETS.map((preset) => (
            <option key={preset.value} value={preset.value}>
              {preset.label}
            </option>
          ))}
        </Select>
        {filters.preset === 'custom' ? (
          <div className="flex flex-col gap-2 pt-1">
            <div className="flex items-center justify-between gap-2 text-xs text-ink-3">
              <span aria-hidden="true">С</span>
              <DateField
                aria-label="С"
                size="sm"
                className="w-32"
                value={filters.from}
                onChange={(from) => onChange({ from })}
              />
            </div>
            <div className="flex items-center justify-between gap-2 text-xs text-ink-3">
              <span aria-hidden="true">По</span>
              <DateField
                aria-label="По"
                size="sm"
                className="w-32"
                value={filters.to}
                onChange={(to) => onChange({ to })}
              />
            </div>
          </div>
        ) : null}
      </div>

      <div className="space-y-1.5">
        <span className="block text-xs font-medium text-ink-2">Порядок</span>
        <Select
          aria-label="Порядок событий"
          value={filters.order}
          onChange={(event) => onChange({ order: event.target.value as EventFilters['order'] })}
        >
          <option value="desc">Сначала новые</option>
          <option value="asc">Сначала старые</option>
        </Select>
      </div>

      {lockedServerId ? null : (
        <div className="space-y-1.5">
          <span className="block text-xs font-medium text-ink-2">Серверы</span>
          {servers.length === 0 ? (
            <p className="text-xs text-ink-3">Нет доступных серверов</p>
          ) : (
            <div className="max-h-48 space-y-1 overflow-y-auto rounded-ctl border border-line p-1">
              {servers.map((server) => (
                <Checkbox
                  key={server.id}
                  label={
                    <span className="truncate">
                      {server.display_name ?? server.slug ?? server.id.slice(0, 8)}
                    </span>
                  }
                  checked={filters.servers.includes(server.id)}
                  onChange={() => onChange({ servers: toggleValue(filters.servers, server.id) })}
                  className="px-1.5"
                />
              ))}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

const BAR_TRIGGER =
  'inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-ctl border border-line bg-surface px-2.5 text-xs text-ink-2 transition-colors duration-150 hover:border-ink-3 hover:text-ink pointer-coarse:h-10';

/**
 * Те же фильтры одной строкой для тулбара на desktop (§2.D, шаблон 1.3): «Тип события» и
 * «Серверы» — выпадающие списки с чекбоксами, «Период» и «Порядок» — селекты. На телефоне
 * журнал по-прежнему открывает `FilterPanel` в шторке.
 */
export function FilterBar({
  filters,
  servers,
  kinds,
  lockedServerId,
  onChange,
}: {
  filters: EventFilters;
  servers: ServerOption[];
  kinds: Array<{ value: string; label: string }>;
  lockedServerId: string | undefined;
  onChange: (partial: Partial<EventFilters>) => void;
}) {
  return (
    <>
      <Popover>
        <PopoverTrigger className={BAR_TRIGGER}>
          {filters.kinds.length > 0 ? `Тип события (${filters.kinds.length})` : 'Тип события'}
          <ChevronDownIcon aria-hidden className="size-3.5 text-ink-4" />
        </PopoverTrigger>
        <PopoverContent align="start" className="w-64 space-y-1">
          {filters.kinds.length > 0 ? (
            <Button variant="plain" size="sm" onClick={() => onChange({ kinds: [] })}>
              Сбросить
            </Button>
          ) : null}
          <div className="max-h-72 space-y-1 overflow-y-auto">
            {kinds.map((option) => (
              <Checkbox
                key={option.value}
                label={<span className="truncate">{option.label}</span>}
                checked={filters.kinds.includes(option.value)}
                onChange={() => onChange({ kinds: toggleValue(filters.kinds, option.value) })}
                className="px-1.5"
              />
            ))}
          </div>
        </PopoverContent>
      </Popover>

      <div className="w-40">
        <Select
          aria-label="Период"
          value={filters.preset}
          onChange={(event) => onChange({ preset: event.target.value as EventFilters['preset'] })}
        >
          {COMMON_DATE_PRESETS.map((preset) => (
            <option key={preset.value} value={preset.value}>
              {preset.label}
            </option>
          ))}
        </Select>
      </div>
      {filters.preset === 'custom' ? (
        <>
          <DateField
            aria-label="С"
            size="sm"
            className="w-32"
            value={filters.from}
            onChange={(from) => onChange({ from })}
          />
          <DateField
            aria-label="По"
            size="sm"
            className="w-32"
            value={filters.to}
            onChange={(to) => onChange({ to })}
          />
        </>
      ) : null}

      <div className="w-40">
        <Select
          aria-label="Порядок событий"
          value={filters.order}
          onChange={(event) => onChange({ order: event.target.value as EventFilters['order'] })}
        >
          <option value="desc">Сначала новые</option>
          <option value="asc">Сначала старые</option>
        </Select>
      </div>

      {lockedServerId || servers.length === 0 ? null : (
        <Popover>
          <PopoverTrigger className={BAR_TRIGGER}>
            {filters.servers.length > 0 ? `Серверы (${filters.servers.length})` : 'Все серверы'}
            <ChevronDownIcon aria-hidden className="size-3.5 text-ink-4" />
          </PopoverTrigger>
          <PopoverContent align="start" className="w-64">
            <div className="max-h-72 space-y-1 overflow-y-auto">
              {servers.map((server) => (
                <Checkbox
                  key={server.id}
                  label={
                    <span className="truncate">
                      {server.display_name ?? server.slug ?? server.id.slice(0, 8)}
                    </span>
                  }
                  checked={filters.servers.includes(server.id)}
                  onChange={() => onChange({ servers: toggleValue(filters.servers, server.id) })}
                  className="px-1.5"
                />
              ))}
            </div>
          </PopoverContent>
        </Popover>
      )}
    </>
  );
}
