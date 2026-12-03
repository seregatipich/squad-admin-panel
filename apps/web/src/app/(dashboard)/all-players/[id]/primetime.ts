import { isArrayOf, isFiniteNumber, isRecord } from '@/lib/json-guards';

/**
 * `GET /players/{id}/primetime` (`players/types.rs` `Primetime`): `minutes[weekday][hour]`,
 * Monday first, `Europe/Moscow` hours, over the backend's default window of
 * {@link PRIMETIME_WINDOW_DAYS} days. The backend sends no peak range, so the card draws none.
 */
export interface PrimetimeResponse {
  /** Online minutes per hour of the day, all weekdays together: exactly 24 entries. */
  byHour: number[];
}

/** `DEFAULT_PRIMETIME_PERIOD` of the backend (the card sends no `from`/`to`). */
export const PRIMETIME_WINDOW_DAYS = 90;
/** The hours are `Europe/Moscow` (UTC+3, no DST). */
export const PRIMETIME_OFFSET_MINUTES = 180;

export function primetimeUrl(playerId: string): string {
  return `/api/v1/players/${encodeURIComponent(playerId)}/primetime`;
}

const isHourRow = (row: unknown): row is number[] =>
  isArrayOf(row, isFiniteNumber) && row.length === 24;

/**
 * Validates a decoded primetime body (7 rows of 24 numbers) and folds the weekdays into one
 * 24-hour histogram; `null` on shape mismatch so a drifted response renders as an error.
 */
export function parsePrimetime(json: unknown): PrimetimeResponse | null {
  if (!isRecord(json) || !isArrayOf(json.minutes, isHourRow) || json.minutes.length !== 7) {
    return null;
  }
  const rows = json.minutes;
  return {
    byHour: Array.from({ length: 24 }, (_, hour) =>
      rows.reduce((sum, row) => sum + (row[hour] ?? 0), 0),
    ),
  };
}
