'use client';

import { type InputHTMLAttributes, type KeyboardEvent, useState } from 'react';
import { TextInput } from './Field';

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
 */
export function DateField({ value, onChange, size = 'md', className, ...rest }: DateFieldProps) {
  const [draft, setDraft] = useState(() => isoToRuDate(value));
  const [seen, setSeen] = useState(value);
  const [invalid, setInvalid] = useState(false);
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

  return (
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
      className={className}
    />
  );
}
