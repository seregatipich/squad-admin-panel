'use client';

import { type KeyboardEvent, type PointerEvent, type ReactNode, useId, useState } from 'react';
import {
  CHART_AXIS,
  CHART_FRAME,
  CHART_GRID,
  CHART_HOVER,
  CHART_HOVER_OPACITY,
} from '@/lib/chart-tokens';
import { niceHourMax, yTickHours } from './presence-chart';

/*
 * Fixed viewBox keeps proportions at any scale (`preserveAspectRatio="none"` squashes labels);
 * the left margin holds the hour labels.
 */
const VIEW_W = 720;
const VIEW_H = 200;
const PAD = { top: 12, right: 8, bottom: 22, left: 34 };
const INNER_W = VIEW_W - PAD.left - PAD.right;
const INNER_H = VIEW_H - PAD.top - PAD.bottom;

/** One part of a day's stacked bar; `className` or `fill` colours it. */
export interface DailyBarSegment {
  seconds: number;
  className?: string;
  fill?: string;
}

/**
 * Pure-SVG stacked bar chart of seconds per day, shared by the player profile and the
 * live-roster card: hour grid on the Y axis (`niceHourMax` picks a round top), a day label
 * every few bars, and a readout above the plot. The caller owns the data.
 *
 * The readout is an accessible tooltip (APG "tooltip" + "slider" patterns). The chart is one tab
 * stop with `role="slider"` over the days: focusing it with the keyboard shows the newest day,
 * Left/Right/Home/End move the day, Escape dismisses the tooltip without leaving the chart, and
 * blur hides it. The tooltip is `role="tooltip"`, referenced by `aria-describedby` while shown,
 * and `aria-valuetext` names the day. A hovering pointer takes precedence over the keyboard day.
 *
 * @param days Days from the oldest to the newest; a day without seconds draws no bar.
 * @param segmentsOf The stacked segments of a day, bottom first.
 * @param ariaLabel Accessible name of the chart.
 * @param readout Content of the tooltip for the active day, or the hint (shown without
 *   `role="tooltip"`) when no day is active.
 * @param barTitle Optional native tooltip of a day's bar.
 */
export function DailyBarsChart<T extends { day: string }>({
  days,
  segmentsOf,
  ariaLabel,
  readout,
  barTitle,
}: {
  days: readonly T[];
  segmentsOf: (day: T) => readonly DailyBarSegment[];
  ariaLabel: string;
  readout: (hovered: T | null) => ReactNode;
  barTitle?: (day: T) => string;
}) {
  const [pointerDay, setPointerDay] = useState<number | null>(null);
  const [keyboardDay, setKeyboardDay] = useState<number | null>(null);
  const tooltipId = useId();

  const totals = days.map((day) => segmentsOf(day).reduce((sum, part) => sum + part.seconds, 0));
  const hourMax = niceHourMax(Math.max(1, ...totals));
  const slot = INNER_W / days.length;
  const barWidth = Math.max(1, slot * 0.72);
  const labelStep = Math.max(1, Math.ceil(days.length / 6));
  const baseline = PAD.top + INNER_H;

  const lastDay = days.length - 1;
  const chosenDay = pointerDay ?? keyboardDay;
  const hovered = chosenDay === null ? null : Math.min(chosenDay, lastDay);

  const pickDay = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width === 0) return;
    const plotX = ((event.clientX - rect.left) / rect.width) * VIEW_W - PAD.left;
    if (plotX < 0 || plotX > INNER_W) {
      setPointerDay(null);
      return;
    }
    setPointerDay(Math.min(lastDay, Math.max(0, Math.floor(plotX / slot))));
  };

  const moveDay = (event: KeyboardEvent<HTMLDivElement>) => {
    const from = hovered ?? lastDay;
    const moves: Record<string, number> = {
      ArrowLeft: Math.max(0, from - 1),
      ArrowRight: Math.min(lastDay, from + 1),
      Home: 0,
      End: lastDay,
    };
    const target = moves[event.key];
    if (target !== undefined) {
      event.preventDefault();
      setKeyboardDay(target);
      return;
    }
    // Escape inside a dialog would also close the dialog: while the tooltip is shown it only dismisses the tooltip.
    if (event.key === 'Escape' && hovered !== null) {
      event.preventDefault();
      event.stopPropagation();
      setPointerDay(null);
      setKeyboardDay(null);
    }
  };

  if (days.length === 0) return null;

  const valueDay = days[hovered ?? lastDay];
  const hoveredDay = hovered === null ? null : (days[hovered] ?? null);

  return (
    <div className="space-y-1">
      <div id={tooltipId} role={hoveredDay ? 'tooltip' : undefined} className="h-4 text-xs">
        {readout(hoveredDay)}
      </div>
      <div
        role="slider"
        tabIndex={0}
        aria-label={ariaLabel}
        aria-orientation="horizontal"
        aria-valuemin={1}
        aria-valuemax={days.length}
        aria-valuenow={(hovered ?? lastDay) + 1}
        aria-valuetext={valueDay?.day}
        aria-describedby={hoveredDay ? tooltipId : undefined}
        onKeyDown={moveDay}
        onFocus={(event) => {
          if (event.currentTarget.matches(':focus-visible')) setKeyboardDay(lastDay);
        }}
        onBlur={() => setKeyboardDay(null)}
        className="rounded-ctl"
      >
        <svg
          viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
          className="w-full touch-none"
          aria-hidden="true"
          onPointerMove={pickDay}
          onPointerDown={pickDay}
          onPointerLeave={() => setPointerDay(null)}
        >
          {yTickHours(hourMax).map((hour) => {
            const y = baseline - (hour / hourMax) * INNER_H;
            return (
              <g key={hour}>
                <line
                  x1={PAD.left}
                  y1={y}
                  x2={PAD.left + INNER_W}
                  y2={y}
                  stroke={CHART_GRID}
                  strokeWidth="0.5"
                />
                <text x={PAD.left - 4} y={y + 3} textAnchor="end" fontSize="9" fill={CHART_AXIS}>
                  {hour}ч
                </text>
              </g>
            );
          })}

          {hovered !== null ? (
            <rect
              x={PAD.left + hovered * slot}
              y={PAD.top}
              width={slot}
              height={INNER_H}
              fill={CHART_HOVER}
              opacity={CHART_HOVER_OPACITY}
              pointerEvents="none"
            />
          ) : null}

          {days.map((day, index) => {
            if ((totals[index] ?? 0) <= 0) return null;
            let top = baseline;
            return (
              <g key={day.day}>
                {barTitle ? <title>{barTitle(day)}</title> : null}
                {segmentsOf(day).map((part, partIndex) => {
                  const height = (part.seconds / (hourMax * 3600)) * INNER_H;
                  if (height <= 0) return null;
                  top -= height;
                  return (
                    <rect
                      // biome-ignore lint/suspicious/noArrayIndexKey: segments are a fixed ordered stack
                      key={partIndex}
                      x={PAD.left + index * slot + (slot - barWidth) / 2}
                      y={top}
                      width={barWidth}
                      height={Math.max(0.4, height)}
                      className={part.className}
                      fill={part.fill}
                      opacity={index === hovered ? 1 : 0.82}
                      pointerEvents="none"
                    />
                  );
                })}
              </g>
            );
          })}

          <line
            x1={PAD.left}
            y1={baseline}
            x2={PAD.left + INNER_W}
            y2={baseline}
            stroke={CHART_FRAME}
            strokeWidth="1"
          />

          {days.map((day, index) =>
            index % labelStep === 0 ? (
              <text
                key={`lbl-${day.day}`}
                x={PAD.left + index * slot + slot / 2}
                y={VIEW_H - 6}
                textAnchor="middle"
                fontSize="9"
                fill={CHART_AXIS}
              >
                {day.day.slice(5)}
              </text>
            ) : null,
          )}
        </svg>
      </div>
    </div>
  );
}
