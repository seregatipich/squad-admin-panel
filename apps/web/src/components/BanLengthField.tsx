'use client';
import { useId } from 'react';
import { Select, TextInput } from '@/components/ui';

/**
 * Ban-length choices shared by the bulk modal and the live-roster
 * quick-moderation dialog. `value` — это сериализованная строка
 * `ban_length` схемы API (`/^\d+[smhdwMy]?$/`, `'0'` — навсегда).
 */
export const BAN_LENGTHS: ReadonlyArray<{ value: string; label: string; permanent: boolean }> = [
  { value: '1h', label: '1 час', permanent: false },
  { value: '6h', label: '6 часов', permanent: false },
  { value: '12h', label: '12 часов', permanent: false },
  { value: '1d', label: '1 день', permanent: false },
  { value: '3d', label: '3 дня', permanent: false },
  { value: '7d', label: '7 дней', permanent: false },
  { value: '30d', label: '30 дней', permanent: false },
  { value: '0', label: 'Пермач', permanent: true },
];

/** Значение <select> для режима «свой срок» — само по себе не ban_length. */
export const CUSTOM_BAN_LENGTH = 'custom';

/** Единицы произвольного срока в формате `BAN_LENGTH_PATTERN`. */
const CUSTOM_UNITS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'm', label: 'минут' },
  { value: 'h', label: 'часов' },
  { value: 'd', label: 'дней' },
  { value: 'w', label: 'недель' },
  { value: 'M', label: 'месяцев' },
];

const LENGTH_RE = /^(\d+)([smhdwMy])?$/;
const PRESET_VALUES = new Set(BAN_LENGTHS.map((entry) => entry.value));

/* Плитки крупные намеренно: выбор срока — ключевое решение формы, и цель
   размером 56×(ширина колонки) попадается без прицеливания. «Пермач»
   выделяется критическим оттенком уже на выборе. */
const TILE_BASE =
  'inline-flex h-14 items-center justify-center rounded-card border px-3 text-sm font-medium transition-colors';
const TILE_ON = 'border-accent bg-accent/15 text-ink';
/* Длинные сроки (неделя и дольше) теплеют к warn — суровость наказания
   считывается с плитки до клика, а «Пермач» остаётся единственным критом. */
const TILE_LONG_ON = 'border-warn bg-warn/15 text-warn-ink hatch';
const TILE_PERM_ON = 'border-crit bg-crit/15 text-crit-ink hatch';
const LONG_LENGTHS = new Set(['7d', '30d']);
const TILE_OFF = 'border-line bg-transparent text-ink-3 hover:border-line-2 hover:text-ink-2';

/** Человекочитаемая подпись сериализованного срока — для экрана подтверждения. */
export function describeBanLength(value: string): string {
  const preset = BAN_LENGTHS.find((entry) => entry.value === value);
  if (preset) return preset.label;
  const match = LENGTH_RE.exec(value);
  if (!match) return value;
  const unit = CUSTOM_UNITS.find((entry) => entry.value === (match[2] ?? 'd'));
  return `${match[1]} ${unit?.label ?? ''}`.trim();
}

/**
 * Выбор срока бана плитками («квадратиками»): короткие пресеты,
 * «Навсегда» и «Свой срок…» с числом + единицей. Плитки — toggle-кнопки
 * с `aria-pressed` внутри `role="group"` (выбор поведенчески одиночный).
 * Компонент контролируемый: наружу уходит уже
 * сериализованная строка для API, поэтому сброс формы у родителя
 * возвращает и этот контрол в пресет.
 */
export function BanLengthField({
  id,
  value,
  onChange,
  canBanTemp,
  canBanPerm,
}: {
  id: string;
  value: string;
  onChange: (banLength: string) => void;
  canBanTemp: boolean;
  canBanPerm: boolean;
}) {
  const customAmountId = useId();
  const customUnitId = useId();
  const presets = BAN_LENGTHS.filter((entry) => (entry.permanent ? canBanPerm : canBanTemp));

  // Значение парсится как длительность, но не входит в пресеты — значит,
  // оно пришло из режима «свой срок» и поля показывают его же разобранным.
  // '' — стёртое число в кастомном поле: родители никогда не передают его
  // сами, поэтому пустое значение тоже держит кастомный UI открытым.
  const match = LENGTH_RE.exec(value);
  const isCustom =
    value === '' || (!PRESET_VALUES.has(value) && match !== null && Number(match[1]) > 0);
  const customAmount = isCustom ? (match?.[1] ?? '') : '2';
  const customUnit = isCustom ? (match?.[2] ?? 'd') : 'h';

  return (
    <div className="space-y-2">
      {/* Плитки срока: весь выбор виден сразу, без раскрытия списка. */}
      {/* label живёт в FieldRow родителя без id — группа получает своё
          имя через aria-label на <fieldset> (биоме требует семантический
          элемент вместо role="group" на <div>). */}
      <fieldset
        aria-label="Срок бана"
        id={id}
        className="grid grid-cols-2 gap-2 border-0 p-0 sm:grid-cols-3 md:grid-cols-4"
      >
        {presets.map((entry) => {
          const active = !isCustom && value === entry.value;
          const onClass = entry.permanent
            ? TILE_PERM_ON
            : LONG_LENGTHS.has(entry.value)
              ? TILE_LONG_ON
              : TILE_ON;
          return (
            <button
              key={entry.value}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(entry.value)}
              className={`${TILE_BASE} ${active ? onClass : TILE_OFF}`}
            >
              {entry.label}
            </button>
          );
        })}
        {canBanTemp ? (
          <button
            type="button"
            aria-pressed={isCustom}
            onClick={() => onChange(`${customAmount || '2'}${customUnit}`)}
            className={`${TILE_BASE} ${isCustom ? TILE_ON : TILE_OFF}`}
          >
            Свой срок…
          </button>
        ) : null}
      </fieldset>
      {isCustom ? (
        <div className="flex flex-wrap items-center gap-2">
          <TextInput
            id={customAmountId}
            aria-label="Длительность бана, число"
            inputMode="numeric"
            pattern="[0-9]*"
            className="w-24"
            value={customAmount}
            onChange={(event) => {
              const digits = event.target.value.replace(/\D/g, '').slice(0, 5);
              onChange(digits === '' ? '' : `${digits}${customUnit}`);
            }}
          />
          <Select
            id={customUnitId}
            aria-label="Единица срока бана"
            value={customUnit}
            onChange={(event) => onChange(`${customAmount || '1'}${event.target.value}`)}
          >
            {CUSTOM_UNITS.map((entry) => (
              <option key={entry.value} value={entry.value}>
                {entry.label}
              </option>
            ))}
          </Select>
        </div>
      ) : null}
    </div>
  );
}
