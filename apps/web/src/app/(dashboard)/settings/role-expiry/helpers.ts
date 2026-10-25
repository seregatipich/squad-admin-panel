import {
  ROLE_EXPIRY_WINDOW_DAYS_MAX,
  ROLE_EXPIRY_WINDOW_DAYS_MIN,
  ROLE_EXPIRY_WINDOWS_MAX_COUNT,
} from '@squad/shared-types';

/** Error shown under the windows field; the limits match the API's validation. */
export const WINDOWS_ERROR = `Укажите от 1 до ${ROLE_EXPIRY_WINDOWS_MAX_COUNT} целых чисел от ${ROLE_EXPIRY_WINDOW_DAYS_MIN} до ${ROLE_EXPIRY_WINDOW_DAYS_MAX} через запятую.`;

/** Renders the windows as the form shows them, e.g. `7, 3, 1`. */
export function formatWindows(windows: number[]): string {
  return windows.join(', ');
}

/**
 * Parses the comma-separated reminder windows of the form: 1–10 integers, each within
 * [1, 90] days, as `PUT /api/v1/settings/role-expiry` accepts them. Duplicates are collapsed.
 *
 * @param raw - The text field value, e.g. `7, 3, 1`.
 * @returns The windows in input order, or `null` when the value is invalid.
 */
export function parseWindows(raw: string): number[] | null {
  const parts = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');
  if (parts.length === 0) return null;
  const values: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const value = Number.parseInt(part, 10);
    if (value < ROLE_EXPIRY_WINDOW_DAYS_MIN || value > ROLE_EXPIRY_WINDOW_DAYS_MAX) return null;
    if (!values.includes(value)) values.push(value);
  }
  if (values.length > ROLE_EXPIRY_WINDOWS_MAX_COUNT) return null;
  return values;
}
