import { type DateRangeInput, resolveDateRange } from './date-range';

/** Read access to the page URL's query, satisfied by `URLSearchParams` and `ReadonlyURLSearchParams`. */
export interface ParamsLike {
  get(key: string): string | null;
}

/** A server offered in a list page's server filter. */
export interface ServerOption {
  id: string;
  display_name: string | null;
  slug: string | null;
}

/** The API validates ids as guids and answers 400 for the whole list otherwise. */
export const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The period part every dated list filter carries. */
export interface PeriodFilters<P extends string> {
  preset: P;
  from: string;
  to: string;
}

/**
 * Reads the period from the page URL. A preset outside `presets` falls back to
 * `all`, so a hand-edited link still opens the list.
 */
export function parsePeriod<P extends string>(
  params: ParamsLike,
  presets: ReadonlyArray<{ value: P }>,
): PeriodFilters<P> {
  const preset = params.get('preset');
  return {
    preset: presets.some((entry) => entry.value === preset) ? (preset as P) : ('all' as P),
    from: params.get('from')?.trim() ?? '',
    to: params.get('to')?.trim() ?? '',
  };
}

/** Writes the period into the page URL; `from`/`to` only matter for the `custom` preset. */
export function setPeriodParams(params: URLSearchParams, filters: PeriodFilters<string>): void {
  if (filters.preset !== 'all') params.set('preset', filters.preset);
  if (filters.preset !== 'custom') return;
  if (filters.from) params.set('from', filters.from);
  if (filters.to) params.set('to', filters.to);
}

/** Writes the period as the `dateFrom`/`dateTo` bounds the list API takes. */
export function setDateRangeParams(
  params: URLSearchParams,
  filters: DateRangeInput,
  now: Date,
): void {
  const range = resolveDateRange(filters, now);
  if (range.dateFrom) params.set('dateFrom', range.dateFrom.toISOString());
  if (range.dateTo) params.set('dateTo', range.dateTo.toISOString());
}

/** Splits a comma-separated query value, dropping blanks. */
export function splitCsv(value: string | null): string[] {
  return (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/** The servers fetched from the API plus those only seen on loaded rows, sorted by name. */
export function mergeServerOptions(
  fetched: ServerOption[],
  seenOnRows: ServerOption[],
): ServerOption[] {
  const merged = new Map<string, ServerOption>();
  for (const option of fetched) merged.set(option.id, option);
  for (const option of seenOnRows) {
    if (!merged.has(option.id)) merged.set(option.id, option);
  }
  return Array.from(merged.values()).sort((left, right) =>
    (left.display_name ?? left.slug ?? '').localeCompare(right.display_name ?? right.slug ?? ''),
  );
}
