/**
 * One page of a list (`crates/panel/src/core/pagination.rs`, `Page<T>`).
 * The cursor is opaque (HMAC-signed); there is no total count and no offset.
 */
export interface Page<T> {
  readonly items: readonly T[];
  /** Cursor for the next page; `null` on the last one. */
  readonly next_cursor: string | null;
}

/** Page size the backend uses when the client sends no `limit`. */
export const DEFAULT_PAGE_LIMIT = 50;

/** Query parameters every paginated list accepts. */
export interface PageQuery {
  readonly limit?: number;
  readonly cursor?: string;
}

/** Checks a decoded body is a {@link Page} whose every item passes `isItem`. */
export function isPage<T>(value: unknown, isItem: (item: unknown) => item is T): value is Page<T> {
  if (typeof value !== 'object' || value === null) return false;
  if (!('items' in value) || !('next_cursor' in value)) return false;
  const { items, next_cursor: next } = value;
  return Array.isArray(items) && items.every(isItem) && (next === null || typeof next === 'string');
}

/**
 * Walks a cursor list to the end (or `maxPages`) and concatenates the items.
 * For small lists only (a select's options); screens page with the cursor.
 */
export async function collectPages<T>({
  fetchPage,
  maxPages = 20,
}: {
  fetchPage: (cursor: string | undefined) => Promise<Page<T>>;
  maxPages?: number;
}): Promise<T[]> {
  const all: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page += 1) {
    const { items, next_cursor: next } = await fetchPage(cursor);
    all.push(...items);
    if (next === null) break;
    cursor = next;
  }
  return all;
}
