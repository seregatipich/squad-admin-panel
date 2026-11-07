'use client';

import { formatHour, type OutcomeSegment, sharePercent } from './analytics-data';
import { AXIS_HOURS } from './analytics-window';

/*
 * Категориальные цвета лишь различают соседние доли диаграммы; смысл несёт подпись в легенде.
 */
export const OUTCOME_FILL: Record<string, string> = {
  team1: 'bg-sky-500',
  team2: 'bg-emerald-500',
  draw: 'bg-amber-500',
  unknown: 'bg-neutral-600',
};

/* Две соседние диаграммы рядом: разный оттенок нужен только чтобы взгляд не
   путал их столбики между собой — оценки в цвете нет. */
export const RANKED_FILL = {
  maps: 'bg-accent/80',
  layers: 'bg-purple-500/80',
} as const;

function formatShare(count: number, total: number): string {
  return `${String(sharePercent(count, total)).replace('.', ',')}%`;
}

/**
 * 24 bars, one per UTC hour. The brightest bar is the maximum; the caption
 * names that hour, so the colour is not the only cue.
 */
export function PeakByHourChart({
  peakByHour,
  scale,
  peakHour,
  tall = false,
}: {
  peakByHour: Array<{ hour: number; peak_players: number }>;
  scale: number;
  peakHour: number | null;
  tall?: boolean;
}) {
  return (
    <figure className="space-y-2">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-[13px] font-medium text-ink">Пик игроков по времени суток (UTC)</span>
        {peakHour != null ? (
          <span className="text-xs tabular-nums text-ink-3">Максимум в {formatHour(peakHour)}</span>
        ) : (
          <span className="text-xs text-ink-3">Онлайна за период не было</span>
        )}
      </figcaption>
      <div
        className={`flex items-end gap-1 ${tall ? 'h-40' : 'h-24'}`}
        role="img"
        aria-label="Пик одновременно онлайн игроков по каждому часу суток"
      >
        {peakByHour.map((entry) => {
          const heightPct = Math.round((entry.peak_players / scale) * 100);
          const isPeak = peakHour === entry.hour && entry.peak_players > 0;
          return (
            <div
              key={entry.hour}
              className="flex flex-1 items-end"
              style={{ height: '100%' }}
              title={`${formatHour(entry.hour)} — ${entry.peak_players}`}
            >
              <div
                className={`w-full rounded-t ${isPeak ? 'bg-accent' : 'bg-accent/45'}`}
                style={{ height: `${Math.max(entry.peak_players > 0 ? 4 : 1, heightPct)}%` }}
              />
            </div>
          );
        })}
      </div>
      <div className="flex justify-between text-2xs tabular-nums text-ink-3">
        {AXIS_HOURS.map((hour) => (
          <span key={hour}>{formatHour(hour)}</span>
        ))}
        <span>23:00</span>
      </div>
    </figure>
  );
}

export function OutcomeBreakdown({
  total,
  segments,
}: {
  total: number;
  segments: OutcomeSegment[];
}) {
  return (
    <figure className="space-y-2">
      <figcaption className="text-[13px] font-medium text-ink">Исходы матчей ({total})</figcaption>
      {total === 0 ? (
        <p className="text-xs text-ink-3">Матчей за период нет.</p>
      ) : (
        <>
          <div className="flex h-3 w-full gap-[2px] overflow-hidden rounded-ctl">
            {segments
              .filter((seg) => seg.count > 0)
              .map((seg) => (
                <div
                  key={seg.key}
                  className={OUTCOME_FILL[seg.key]}
                  style={{ width: `${seg.percent}%` }}
                  title={`${seg.label}: ${seg.count} (${seg.percent}%)`}
                />
              ))}
          </div>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-3">
            {segments.map((seg) => (
              <li key={seg.key} className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 rounded-full ${OUTCOME_FILL[seg.key]}`}
                />
                <span>{seg.label}</span>
                <span className="tabular-nums text-ink-2">
                  {seg.count} · {formatShare(seg.count, total)}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </figure>
  );
}

export function RankedBars({
  title,
  rows,
  max,
  fill,
  total,
  emptyLabel = 'Нет данных.',
}: {
  title: string;
  rows: Array<{ label: string; value: number }>;
  max: number;
  fill: string;
  /** When set, each row also shows its share of this total. */
  total?: number;
  emptyLabel?: string;
}) {
  return (
    <figure className="space-y-2">
      <figcaption className="text-[13px] font-medium text-ink">{title}</figcaption>
      {rows.length === 0 ? (
        <p className="text-xs text-ink-3">{emptyLabel}</p>
      ) : (
        <ul className="space-y-1.5">
          {rows.map((row) => (
            <li key={row.label} className="flex items-center gap-2">
              <span className="w-32 shrink-0 truncate text-xs text-ink-2" title={row.label}>
                {row.label}
              </span>
              <span className="flex h-4 flex-1 items-center rounded-ctl bg-raised">
                <span
                  className={`h-4 rounded-ctl ${fill}`}
                  style={{ width: `${Math.max(4, Math.round((row.value / max) * 100))}%` }}
                />
              </span>
              <span className="w-16 shrink-0 text-right text-xs tabular-nums text-ink-2">
                {row.value}
                {total !== undefined && total > 0 ? ` · ${formatShare(row.value, total)}` : ''}
              </span>
            </li>
          ))}
        </ul>
      )}
    </figure>
  );
}
