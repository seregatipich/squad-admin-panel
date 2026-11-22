'use client';

import { cn } from 'cn';
import { type InputHTMLAttributes, type KeyboardEvent, useState } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/shadcn/popover';
import { Calendar } from './Calendar';
import { TextInput } from './Field';
import { CalendarIcon } from './icons';

/** `2026-11-22` → `22.11.2026`; пустое и неполное значение — пустая строка. */
export function isoToRuDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return match ? `${match[3]}.${match[2]}.${match[1]}` : '';
}

/**
 * Разбирает дату, набранную по-русски: `22.11.2026`, `22/11/2026`, `22-11-2026`, `22112026`,
 * `2.1.2026`. Возвращает `YYYY-MM-DD`, пустую строку для пустого ввода и `null`, если такой даты нет.
 */
export function parseRuDate(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === '') return '';
  const match =
    /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(trimmed) ??
    /^(\d{2})(\d{2})(\d{4})$/.exec(trimmed);
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export type DateFieldProps = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'value' | 'onChange' | 'type' | 'size'
> & {
  /** Дата `YYYY-MM-DD` или пустая строка. */
  value: string;
  /** Вызывается с `YYYY-MM-DD` или пустой строкой, когда набранное — настоящая дата. */
  onChange: (iso: string) => void;
  size?: 'sm' | 'md';
};

/**
 * Поле даты в русском формате `дд.мм.гггг` (BUG-12): нативный `input[type=date]` берёт маску из
 * языка браузера и в русском интерфейсе показывал `mm/dd/yyyy`. Значение наружу — тот же
 * `YYYY-MM-DD`, что отдавал нативный контрол, поэтому запросы и фильтры не меняются. Набранное
 * применяется по Enter и при уходе из поля; несуществующая дата подсвечивается и не применяется.
 * Кнопка-календарь справа открывает месячную сетку (review-pkg3 W4); выбор дня — то же `onChange`.
 * `className` (ширина) — у обёртки, поле занимает её целиком.
 */
export function DateField({ value, onChange, size = 'md', className, ...rest }: DateFieldProps) {
  const [draft, setDraft] = useState(() => isoToRuDate(value));
  const [seen, setSeen] = useState(value);
  const [invalid, setInvalid] = useState(false);
  const [calendarOpen, setCalendarOpen] = useState(false);
  if (seen !== value) {
    setSeen(value);
    setDraft(isoToRuDate(value));
    setInvalid(false);
  }

  const commit = () => {
    const iso = parseRuDate(draft);
    if (iso === null) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setDraft(isoToRuDate(iso));
    if (iso !== value) onChange(iso);
  };

  const pick = (iso: string) => {
    setCalendarOpen(false);
    setInvalid(false);
    setDraft(isoToRuDate(iso));
    if (iso !== value) onChange(iso);
  };

  return (
    <span className={cn('relative inline-flex w-full', className)}>
      <TextInput
        {...rest}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        placeholder={rest.placeholder ?? 'дд.мм.гггг'}
        size={size}
        invalid={invalid}
        value={draft}
        maxLength={10}
        onChange={(event) => {
          setDraft(event.target.value);
          if (invalid) setInvalid(false);
        }}
        onBlur={commit}
        onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
          }
        }}
        className="pr-8 pointer-coarse:pr-10"
      />
      <Popover open={calendarOpen} onOpenChange={setCalendarOpen}>
        <PopoverTrigger
          disabled={rest.disabled}
          aria-label="Выбрать дату в календаре"
          className="absolute inset-y-0 right-0 grid w-8 place-items-center rounded-r-ctl text-ink-3 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40 pointer-coarse:w-10"
        >
          <CalendarIcon className="size-4" />
        </PopoverTrigger>
        <PopoverContent align="end" className="w-64">
          <Calendar value={value} onSelect={pick} />
        </PopoverContent>
      </Popover>
    </span>
  );
}
