'use client';
import {
  BAN_LENGTH_UNIT_MILLISECONDS,
  MAX_TEMPORARY_BAN_DAYS,
} from '@squad/shared-config/ban-length';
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
  { value: '0', label: 'Навсегда', permanent: true },
];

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

/**
 * Ограничивает число произвольного срока: без `mod:ban_perm` бан дольше `MAX_TEMPORARY_BAN_DAYS`
 * суток API считает бессрочным и отказывает, поэтому поле не даёт набрать больше.
 */
function capAmount(digits: string, unit: string, canBanPerm: boolean): string {
  if (canBanPerm || digits === '') return digits;
  const unitMs = BAN_LENGTH_UNIT_MILLISECONDS[unit as keyof typeof BAN_LENGTH_UNIT_MILLISECONDS];
  const maxAmount = Math.floor((MAX_TEMPORARY_BAN_DAYS * BAN_LENGTH_UNIT_MILLISECONDS.d) / unitMs);
  return String(Math.min(Number(digits), maxAmount));
}

const TILE_BASE =
  'inline-flex h-7 items-center rounded-ctl border px-2.5 text-2xs font-medium transition-colors';
const TILE_ON = 'border-accent bg-accent/15 text-ink';
const TILE_OFF = 'border-line bg-transparent text-ink-3 hover:border-line-2 hover:text-ink-2';

/**
 * Годится ли сериализованный срок для отправки: пресет или положительное
 * число с единицей. `'0h'`/`'0d'` и пустая строка — не годятся: API читает
 * нулевую длительность как «навсегда» (нужен `mod:ban_perm`), а в UI это
 * выглядело бы как «ничего не выбрано».
 */
export function isBanLengthValid(value: string): boolean {
  if (PRESET_VALUES.has(value)) return true;
  const match = LENGTH_RE.exec(value);
  return match !== null && Number(match[1]) > 0;
}

/**
 * Минуты срока для `duration_minutes` в `POST /moderation/bulk`; `null` — бессрочно (`'0'`, ноль
 * в любой единице). Без единицы — дни, как в прежней схеме `ban_length`. Секунды округляются вверх.
 */
export function banLengthMinutes(value: string): number | null {
  const match = LENGTH_RE.exec(value);
  if (!match) return null;
  const amount = Number(match[1]);
  if (amount === 0) return null;
  const unitMs =
    BAN_LENGTH_UNIT_MILLISECONDS[(match[2] ?? 'd') as keyof typeof BAN_LENGTH_UNIT_MILLISECONDS];
  return Math.ceil((amount * unitMs) / 60_000);
}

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

  // Всё, что не входит в пресеты, пришло из режима «свой срок» и поля
  // показывают его разобранным. В том числе '' (стёртое число) и '0h'
  // (набранный ноль): поле остаётся на экране с подсказкой, а не исчезает.
  const match = LENGTH_RE.exec(value);
  const isCustom = !PRESET_VALUES.has(value);
  const customInvalid = isCustom && !isBanLengthValid(value);
  const customAmount = isCustom ? (match?.[1] ?? '') : '2';
  const customUnit = isCustom ? (match?.[2] ?? 'd') : 'h';

  return (
    <div className="space-y-2">
      {/* Плитки срока: весь выбор виден сразу, без раскрытия списка. */}
      {/* label живёт в FieldRow родителя без id — группа получает своё
          имя через aria-label на <fieldset> (биоме требует семантический
          элемент вместо role="group" на <div>). */}
      <fieldset aria-label="Срок бана" id={id} className="flex flex-wrap gap-1.5 border-0 p-0">
        {presets.map((entry) => {
          const active = !isCustom && value === entry.value;
          return (
            <button
              key={entry.value}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(entry.value)}
              className={`${TILE_BASE} ${active ? TILE_ON : TILE_OFF}`}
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
            size="sm"
            className="w-20"
            value={customAmount}
            invalid={customInvalid}
            onChange={(event) => {
              const digits = event.target.value.replace(/\D/g, '').slice(0, 5);
              const capped = capAmount(digits, customUnit, canBanPerm);
              onChange(capped === '' ? '' : `${capped}${customUnit}`);
            }}
          />
          <Select
            id={customUnitId}
            aria-label="Единица срока бана"
            size="sm"
            value={customUnit}
            onChange={(event) =>
              onChange(
                `${capAmount(customAmount || '1', event.target.value, canBanPerm)}${event.target.value}`,
              )
            }
          >
            {CUSTOM_UNITS.map((entry) => (
              <option key={entry.value} value={entry.value}>
                {entry.label}
              </option>
            ))}
          </Select>
        </div>
      ) : null}
      {isCustom && !canBanPerm ? (
        <p className="text-xs text-ink-3">
          Без права на бессрочный бан срок не больше {MAX_TEMPORARY_BAN_DAYS} дней.
        </p>
      ) : null}
      {customInvalid ? (
        <p role="alert" className="text-xs text-crit">
          Укажите срок больше нуля. Для бессрочного бана выберите «Навсегда».
        </p>
      ) : null}
    </div>
  );
}
