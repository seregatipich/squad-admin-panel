/** ISO-8601 text of a `Date` or of a timestamp string from a raw SQL query; `null` stays `null`. */
export function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  return (value instanceof Date ? value : new Date(value)).toISOString();
}
