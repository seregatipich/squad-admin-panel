'use client';

import { cn } from 'cn';
import { useState } from 'react';
import { ChevronLeftIcon, ChevronRightIcon } from './icons';

const MONTHS = [
  'Январь',
  'Февраль',
  'Март',
  'Апрель',
  'Май',
  'Июнь',
  'Июль',
  'Август',
  'Сентябрь',
  'Октябрь',
  'Ноябрь',
  'Декабрь',
];
const MONTHS_GENITIVE = [
  'января',
  'февраля',
  'марта',
  'апреля',
  'мая',
  'июня',
  'июля',
  'августа',
  'сентября',
  'октября',
  'ноября',
  'декабря',
];
const WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function toIso(year: number, month: number, day: number): string {
  return `${year}-${pad(month + 1)}-${pad(day)}`;
}

function parseIso(iso: string): { year: number; month: number } | null {
  const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(iso);
  return match ? { year: Number(match[1]), month: Number(match[2]) - 1 } : null;
}

export type CalendarProps = {
  /** Выбранная дата `YYYY-MM-DD` или пустая строка. */
  value: string;
  /** Вызывается с `YYYY-MM-DD` выбранного дня. */
  onSelect: (iso: string) => void;
};

/**
 * Месячная сетка с русскими подписями, неделя с понедельника (review-pkg3 W4). Только выбор дня:
 * значение наружу — тот же `YYYY-MM-DD`, что даёт набор в {@link DateField}.
 */
export function Calendar({ value, onSelect }: CalendarProps) {
  const today = new Date();
  const todayIso = toIso(today.getFullYear(), today.getMonth(), today.getDate());
  const [view, setView] = useState(
    () => parseIso(value) ?? { year: today.getFullYear(), month: today.getMonth() },
  );
  const shift = (delta: number) =>
    setView(({ year, month }) => {
      const next = new Date(year, month + delta, 1);
      return { year: next.getFullYear(), month: next.getMonth() };
    });

  const firstWeekday = (new Date(view.year, view.month, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(view.year, view.month + 1, 0).getDate();
  const days = Array.from({ length: daysInMonth }, (_, index) => index + 1);
  const navButton =
    'grid size-8 place-items-center rounded-ctl text-ink-2 hover:bg-raised hover:text-ink focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:size-10';

  return (
    <div className="flex w-full flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          className={navButton}
          aria-label="Предыдущий месяц"
          onClick={() => shift(-1)}
        >
          <ChevronLeftIcon className="size-4" />
        </button>
        <span className="text-xs font-medium text-ink" aria-live="polite">
          {MONTHS[view.month]} {view.year}
        </span>
        <button
          type="button"
          className={navButton}
          aria-label="Следующий месяц"
          onClick={() => shift(1)}
        >
          <ChevronRightIcon className="size-4" />
        </button>
      </div>
      <div className="grid grid-cols-7 gap-0.5 text-center">
        {WEEKDAYS.map((weekday) => (
          <span key={weekday} className="py-1 text-2xs text-ink-3" aria-hidden>
            {weekday}
          </span>
        ))}
        {days.map((day) => {
          const iso = toIso(view.year, view.month, day);
          const selected = iso === value;
          return (
            <button
              key={iso}
              type="button"
              aria-label={`${day} ${MONTHS_GENITIVE[view.month]} ${view.year}`}
              aria-pressed={selected}
              aria-current={iso === todayIso ? 'date' : undefined}
              onClick={() => onSelect(iso)}
              // Первое число встаёт под свой день недели, остальные идут следом.
              style={day === 1 ? { gridColumnStart: firstWeekday + 1 } : undefined}
              className={cn(
                'h-8 rounded-ctl font-mono text-xs tabular-nums transition-colors pointer-coarse:h-10',
                'focus-visible:outline-2 focus-visible:outline-accent',
                selected
                  ? 'bg-accent text-bg'
                  : iso === todayIso
                    ? 'text-accent ring-1 ring-accent/50 ring-inset hover:bg-raised'
                    : 'text-ink hover:bg-raised',
              )}
            >
              {day}
            </button>
          );
        })}
      </div>
      <div className="flex justify-end">
        <button
          type="button"
          className="rounded-ctl px-2 py-1 text-xs text-accent hover:bg-raised pointer-coarse:min-h-10"
          onClick={() => onSelect(todayIso)}
        >
          Сегодня
        </button>
      </div>
    </div>
  );
}
