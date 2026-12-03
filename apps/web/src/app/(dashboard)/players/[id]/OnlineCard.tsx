'use client';

import { useState } from 'react';
import { Card, CardHeader, SegmentedControl } from '@/components/ui';
import { parseDailyPresence, presenceDailyPath, presenceDays } from '@/lib/presence-daily';
import { useApiResource } from '@/lib/use-polled-resource';
import {
  PRIMETIME_OFFSET_MINUTES,
  PRIMETIME_WINDOW_DAYS,
  parsePrimetime,
  primetimeUrl,
} from './primetime';
import {
  dailyAxisMax,
  dailyHours,
  fmtDayLabel,
  fmtDayShort,
  fmtHm,
  fmtUtcOffset,
} from './profile-format';

type Range = 30 | 90;
const X_LABELS = 6;

/** Axis labels spread over `count` slots, the outer ones pinned to the edges. */
function AxisLabels({ labels, total }: { labels: Array<[number, string]>; total: number }) {
  return (
    <div className="relative mt-1 h-4" aria-hidden="true">
      {labels.map(([index, text], position) => {
        const style =
          position === 0
            ? { left: 0 }
            : position === labels.length - 1
              ? { right: 0 }
              : { left: `${((index + 0.5) / total) * 100}%`, transform: 'translateX(-50%)' };
        return (
          <span
            key={index}
            className="absolute top-0 whitespace-nowrap font-mono text-2xs text-ink-4"
            style={style}
          >
            {text}
          </span>
        );
      })}
    </div>
  );
}

/**
 * «Онлайн»: hours played per day over 30 or 90 days (hover or ←/→ shows a day) with the
 * total (`Europe/Moscow` days, servers summed), and the primetime histogram by hour of day over
 * the backend's 90-day window.
 */
export function OnlineCard({ playerId }: { playerId: string }) {
  const [range, setRange] = useState<Range>(30);
  const [selected, setSelected] = useState(-1);
  const now = Date.now();
  const daily = useApiResource(presenceDailyPath(playerId, range, now), {
    parse: parseDailyPresence,
  });
  const primetime = useApiResource(primetimeUrl(playerId), { parse: parsePrimetime });

  const days = daily.data ? dailyHours(presenceDays(daily.data, range, now)) : [];
  const axisMax = dailyAxisMax(days.map((day) => day.hours));
  const ticks = Array.from({ length: axisMax / 2 + 1 }, (_, index) => index * 2);
  const totalHours = days.reduce((sum, day) => sum + day.hours, 0);
  const gap = range > 60 ? 1 : 3;
  // A series shorter than X_LABELS maps several slots to one day; each day is labelled once.
  const labelIndices = new Set(
    Array.from({ length: days.length > 1 ? X_LABELS : 0 }, (_, position) =>
      Math.round((position * (days.length - 1)) / (X_LABELS - 1)),
    ),
  );
  const xLabels = days.flatMap(
    (day, index): Array<[number, string]> =>
      labelIndices.has(index) ? [[index, fmtDayShort(day.day)]] : [],
  );
  const selectedDay = selected >= 0 ? days[selected] : undefined;
  const selectedDayText = selectedDay
    ? `${fmtDayLabel(selectedDay.day)} · ${selectedDay.hours > 0 ? fmtHm(selectedDay.hours * 3600) : 'не играл'}`
    : '';

  const hist = primetime.data?.byHour ?? [];
  const histMax = Math.max(1, ...hist);

  function pickFromPointer(clientX: number, element: HTMLElement) {
    const rect = element.getBoundingClientRect();
    const index = Math.floor(((clientX - rect.left) / rect.width) * days.length);
    if (index >= 0 && index < days.length) setSelected(index);
  }

  return (
    <Card as="section" padding="none">
      <CardHeader title="Онлайн" />
      <div className="space-y-4 p-4">
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[13px] font-medium text-ink">Онлайн по дням</h3>
            <SegmentedControl
              size="sm"
              ariaLabel="Период"
              value={String(range)}
              items={[
                { value: '30', label: '30 дней' },
                { value: '90', label: '90 дней' },
              ]}
              onChange={(value) => {
                setRange(value === '90' ? 90 : 30);
                setSelected(-1);
              }}
            />
          </div>
          <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-4 text-xs text-ink-3">
            <span>
              Наиграно{' '}
              <b className="font-mono font-medium text-ink">
                {daily.data ? fmtHm(totalHours * 3600) : '—'}
              </b>
            </span>
            <span className="text-ink-4" aria-hidden="true">
              {selectedDayText}
            </span>
          </div>
          <div className="mt-3">
            {daily.errorMessage ? (
              <div className="text-xs text-crit-ink">{daily.errorMessage}</div>
            ) : (
              <div
                className="rounded-ctl outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent"
                tabIndex={0}
                role="slider"
                aria-label="Онлайн по дням. Стрелки влево и вправо выбирают день"
                aria-valuemin={0}
                aria-valuemax={Math.max(0, days.length - 1)}
                aria-valuenow={selected < 0 ? Math.max(0, days.length - 1) : selected}
                aria-valuetext={selectedDayText || 'День не выбран'}
                onMouseLeave={() => setSelected(-1)}
                onBlur={() => setSelected(-1)}
                onKeyDown={(event) => {
                  const current = selected < 0 ? days.length - 1 : selected;
                  let next = current;
                  if (event.key === 'ArrowLeft') next = Math.max(0, current - 1);
                  else if (event.key === 'ArrowRight')
                    next = Math.min(days.length - 1, current + 1);
                  else if (event.key === 'Home') next = 0;
                  else if (event.key === 'End') next = days.length - 1;
                  else return;
                  event.preventDefault();
                  setSelected(next);
                }}
              >
                <div className="flex gap-2">
                  <div className="relative h-24 w-7 shrink-0" aria-hidden="true">
                    {ticks.map((tick) => (
                      <span
                        key={tick}
                        className="absolute right-0 translate-y-1/2 font-mono text-2xs leading-none text-ink-4"
                        style={{ bottom: `${(tick / axisMax) * 100}%` }}
                      >
                        {tick}ч
                      </span>
                    ))}
                  </div>
                  <div className="relative min-w-0 flex-1">
                    <div
                      className="relative flex h-24 items-end border-b border-line-2"
                      aria-hidden="true"
                      onMouseMove={(event) => pickFromPointer(event.clientX, event.currentTarget)}
                    >
                      {ticks.slice(1).map((tick) => (
                        <div
                          key={tick}
                          className="absolute left-0 right-0 h-px bg-line"
                          style={{ bottom: `${(tick / axisMax) * 100}%` }}
                        />
                      ))}
                      {days.map((day, index) => (
                        <i
                          key={day.day}
                          className={`relative block min-w-0 flex-1 rounded-t-[1px] transition-colors ${
                            index === selected ? 'bg-accent' : 'bg-accent/80'
                          }`}
                          style={{
                            height: `${(day.hours / axisMax) * 100}%`,
                            margin: `0 ${gap / 2}px`,
                          }}
                        />
                      ))}
                    </div>
                    <AxisLabels labels={xLabels} total={days.length} />
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
        <div className="border-t border-line pt-4">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-[13px] font-medium text-ink">Праймтайм</h3>
            <span className="flex gap-2 text-xs text-ink-3">
              <span className="font-mono" title="Часовой пояс">
                {fmtUtcOffset(PRIMETIME_OFFSET_MINUTES)}
              </span>
              <span>за {PRIMETIME_WINDOW_DAYS} дней</span>
            </span>
          </div>
          <div className="mt-3">
            {primetime.errorMessage ? (
              <div className="text-xs text-crit-ink">{primetime.errorMessage}</div>
            ) : (
              <div className="flex gap-2">
                <div className="w-7 shrink-0" aria-hidden="true" />
                <div className="relative min-w-0 flex-1">
                  <div
                    className="relative flex h-16 items-end border-b border-line-2"
                    aria-hidden="true"
                  >
                    {hist.map((minutes, hour) => (
                      <i
                        // biome-ignore lint/suspicious/noArrayIndexKey: the histogram is a fixed 24-hour axis
                        key={hour}
                        className="mx-px block min-w-0 flex-1 rounded-t-[1px] bg-accent/80"
                        style={{ height: `${(minutes / histMax) * 100}%` }}
                      />
                    ))}
                  </div>
                  <AxisLabels
                    labels={[
                      [0, '00'],
                      [6, '06'],
                      [12, '12'],
                      [18, '18'],
                      [23, '23'],
                    ]}
                    total={24}
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </Card>
  );
}
