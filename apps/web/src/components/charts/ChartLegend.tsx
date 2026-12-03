import type { LegendPayload } from 'recharts';

/**
 * Легенда графиков recharts без английских подписей для скринридера: стандартная легенда
 * ставит иконкам `aria-label="<имя> legend icon"`. Здесь цветной квадрат скрыт от скринридера,
 * а читается только подпись серии.
 */
export function ChartLegend({ payload }: { payload?: ReadonlyArray<LegendPayload> }) {
  if (!payload?.length) return null;
  return (
    <ul className="flex flex-wrap justify-center gap-x-3 gap-y-1 text-[11px] text-ink-2">
      {payload.map((entry) => (
        <li key={String(entry.value)} className="inline-flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="inline-block size-2.5 shrink-0 rounded-sm"
            style={{ background: entry.color }}
          />
          {entry.value}
        </li>
      ))}
    </ul>
  );
}
