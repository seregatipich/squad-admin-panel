'use client';

import { useEffect, useState } from 'react';
import { PeriodFields, ServerFilter } from '@/components/ListControls';
import { Checkbox, FieldRow, TextInput } from '@/components/ui';
import { COMMON_DATE_PRESETS } from '@/lib/date-range';
import type { ServerOption } from '@/lib/list-filters';
import type { MatchFilters } from './helpers';

/** Filter form shared by the toolbar drawer and the inline filter column. */
export function MatchFilterPanel({
  filters,
  servers,
  onChange,
}: {
  filters: MatchFilters;
  servers: ServerOption[];
  onChange: (partial: Partial<MatchFilters>) => void;
}) {
  const [layerDraft, setLayerDraft] = useState(filters.layer);
  useEffect(() => {
    setLayerDraft(filters.layer);
  }, [filters.layer]);

  // A blur without edits must not navigate: it would refetch the list (and
  // drop the loaded pages) for an unchanged filter.
  function commitLayer() {
    const layer = layerDraft.trim();
    if (layer !== filters.layer) onChange({ layer });
  }

  return (
    <div className="space-y-4">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          commitLayer();
        }}
      >
        <FieldRow label="Слой">
          <TextInput
            type="search"
            value={layerDraft}
            onChange={(event) => setLayerDraft(event.target.value)}
            onBlur={commitLayer}
            placeholder="Напр. Yehorivka"
          />
        </FieldRow>
      </form>

      <PeriodFields presets={COMMON_DATE_PRESETS} filters={filters} onChange={onChange} />

      <ServerFilter
        servers={servers}
        selected={filters.servers}
        onChange={(ids) => onChange({ servers: ids })}
      />

      <Checkbox
        label="Скрывать сидинг"
        checked={filters.hideSeeding}
        onChange={(event) => onChange({ hideSeeding: event.target.checked })}
      />
    </div>
  );
}
