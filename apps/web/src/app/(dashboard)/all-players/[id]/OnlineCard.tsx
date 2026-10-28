'use client';

import { useState } from 'react';
import { useApiResource } from '@/lib/use-polled-resource';
import { parsePrimetime, primetimeUrl } from './primetime';
import s from './profile.module.css';
import {
  type DailyPresencePoint,
  dailyAxisMax,
  dailyHours,
  fmtDayLabel,
  fmtDayShort,
  fmtHm,
  fmtUtcOffset,
} from './profile-format';

type Range = 30 | 90;
const X_LABELS = 6;

interface DailyResponse {
  from: string;
  to: string;
  series: DailyPresencePoint[];
}

/** Axis labels spread over `count` slots, the outer ones pinned to the edges. */
function AxisLabels({ labels, total }: { labels: Array<[number, string]>; total: number }) {
  return (
    <div className={s.xl} aria-hidden="true">
      {labels.map(([index, text], position) => {
        const style =
          position === 0
            ? { left: 0 }
            : position === labels.length - 1
              ? { right: 0 }
              : { left: `${((index + 0.5) / total) * 100}%`, transform: 'translateX(-50%)' };
        return (
          <span key={index} style={style}>
            {text}
          </span>
        );
      })}
    </div>
  );
}

/**
 * «Онлайн»: hours played per day over 30 or 90 days (hover or ←/→ shows a day) with the
 * total, and the primetime histogram by hour of day with the peak hours in amber.
 */
export function OnlineCard({ playerId }: { playerId: string }) {
  const [range, setRange] = useState<Range>(30);
  const [selected, setSelected] = useState(-1);
  const daily = useApiResource<DailyResponse>(
    `/api/v1/players/${encodeURIComponent(playerId)}/presence/daily?range=${range}`,
  );
  const primetime = useApiResource(primetimeUrl(playerId), { parse: parsePrimetime });

  const days = daily.data ? dailyHours(daily.data.series, daily.data.from, daily.data.to) : [];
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

  const hist = primetime.data?.histogram ?? [];
  const histMax = Math.max(1, ...hist);
  const peak = primetime.data?.primetime ?? null;

  function pickFromPointer(clientX: number, element: HTMLElement) {
    const rect = element.getBoundingClientRect();
    const index = Math.floor(((clientX - rect.left) / rect.width) * days.length);
    if (index >= 0 && index < days.length) setSelected(index);
  }

  return (
    <section aria-label="Онлайн игрока" className={s.card}>
      <div className={s.chd}>
        <h2 className={s.ttl}>Онлайн</h2>
      </div>
      <div className={s.pres}>
        <div>
          <div className={s.ph}>
            <h3>Онлайн по дням</h3>
            <fieldset className={s.seg}>
              <legend className={s.sr}>Период</legend>
              {([30, 90] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={range === value}
                  onClick={() => {
                    setRange(value);
                    setSelected(-1);
                  }}
                >
                  {value} дней
                </button>
              ))}
            </fieldset>
          </div>
          <div className={s.psum}>
            <span>
              Наиграно<b>{daily.data ? fmtHm(totalHours * 3600) : '—'}</b>
            </span>
            <span className={s.nil} aria-hidden="true">
              {selectedDayText}
            </span>
          </div>
          <div className={s.pcw}>
            {daily.errorMessage ? (
              <div className={s.err}>{daily.errorMessage}</div>
            ) : (
              <div
                className={s.dch}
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
                <div className={s.pl}>
                  <div className={s.yax} aria-hidden="true">
                    {ticks.map((tick) => (
                      <span key={tick} style={{ bottom: `${(tick / axisMax) * 100}%` }}>
                        {tick}ч
                      </span>
                    ))}
                  </div>
                  <div className={s.plot}>
                    <div
                      className={s.bars}
                      aria-hidden="true"
                      onMouseMove={(event) => pickFromPointer(event.clientX, event.currentTarget)}
                    >
                      {ticks.map((tick) => (
                        <div
                          key={tick}
                          className={s.gl}
                          style={{ bottom: `${(tick / axisMax) * 100}%` }}
                        />
                      ))}
                      {days.map((day, index) => (
                        <i
                          key={day.day}
                          className={index === selected ? s.on : undefined}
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
        <div>
          <div className={s.ph}>
            <h3>Праймтайм</h3>
            <span className={s.nil} title="Часовой пояс">
              {primetime.data ? fmtUtcOffset(primetime.data.offset_minutes) : ''}
            </span>
          </div>
          <div className={s.psum}>
            <span>
              <span className={`${s.bdg} ${s.tgTk}`}>{peak ? peak.label : '—'}</span>
            </span>
            <span className={s.nil}>
              {primetime.data ? `за ${primetime.data.window.days} дней` : ''}
            </span>
          </div>
          <div className={s.pcw}>
            {primetime.errorMessage ? (
              <div className={s.err}>{primetime.errorMessage}</div>
            ) : (
              <div className={s.pl}>
                <div className={`${s.yax} ${s.yaxNone}`} aria-hidden="true" />
                <div className={s.plot}>
                  <div className={`${s.bars} ${s.hrs}`} aria-hidden="true">
                    {hist.map((seconds, hour) => (
                      <i
                        // biome-ignore lint/suspicious/noArrayIndexKey: the histogram is a fixed 24-hour axis
                        key={hour}
                        className={
                          peak && hour >= peak.start_hour && hour <= peak.end_hour
                            ? s.pt
                            : undefined
                        }
                        style={{ height: `${(seconds / histMax) * 100}%` }}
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
    </section>
  );
}
