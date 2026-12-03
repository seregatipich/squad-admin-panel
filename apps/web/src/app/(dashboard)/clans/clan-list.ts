import type { SortOrder } from './helpers';

/**
 * One row of garnison-backend `GET /api/v1/clans` (`ClanDto`,
 * crates/panel/src/features/clans/types.rs), read into what the directory shows.
 */
export interface ClanListItem {
  id: string;
  tag: string;
  name: string;
  /** `panel` or `rnsquadjs` (managed by clan_tags snapshots). */
  source: string;
  member_count: number;
  priority_expires_at: string | null;
}

/** Directory sort: the backend pages by cursor only, so loaded rows sort in the browser. */
export type ClanListSort = 'name' | 'members';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reads one `ClanDto`; returns `null` for a row without an id or name. */
export function toClanListItem(raw: unknown): ClanListItem | null {
  if (!isRecord(raw)) return null;
  const { id, name } = raw;
  if ((typeof id !== 'number' && typeof id !== 'string') || typeof name !== 'string') return null;
  const legacyTags = Array.isArray(raw.tags) ? raw.tags : [];
  const tag =
    typeof raw.tag === 'string' ? raw.tag : typeof legacyTags[0] === 'string' ? legacyTags[0] : '';
  return {
    id: String(id),
    tag,
    name,
    source: typeof raw.source === 'string' ? raw.source : 'panel',
    member_count: Number(raw.member_count ?? 0) || 0,
    priority_expires_at:
      typeof raw.priority_expires_at === 'string' ? raw.priority_expires_at : null,
  };
}

/** Reads a `Page<ClanDto>` body. */
export function toClanPage(body: unknown): { items: ClanListItem[]; nextCursor: string | null } {
  const items = isRecord(body) && Array.isArray(body.items) ? body.items : [];
  const nextCursor =
    isRecord(body) && typeof body.next_cursor === 'string' ? body.next_cursor : null;
  return {
    items: items.flatMap((item) => {
      const clan = toClanListItem(item);
      return clan ? [clan] : [];
    }),
    nextCursor,
  };
}

/** `GET /api/v1/clans` query: `ClansQuery` accepts only `source`, `cursor` and `limit`. */
export function clansPath(limit: number, cursor: string | null): string {
  const query = new URLSearchParams({ limit: String(limit) });
  if (cursor) query.set('cursor', cursor);
  return `/api/v1/clans?${query.toString()}`;
}

/** Filters loaded rows by name or tag, then sorts them. */
export function visibleClans(
  items: readonly ClanListItem[],
  q: string,
  sort: ClanListSort,
  order: SortOrder,
): ClanListItem[] {
  const needle = q.trim().toLowerCase();
  const filtered = needle
    ? items.filter(
        (clan) =>
          clan.name.toLowerCase().includes(needle) || clan.tag.toLowerCase().includes(needle),
      )
    : [...items];
  const sign = order === 'asc' ? 1 : -1;
  return filtered.sort((a, b) => {
    const primary =
      sort === 'members' ? a.member_count - b.member_count : a.name.localeCompare(b.name, 'ru');
    return primary !== 0 ? sign * primary : a.name.localeCompare(b.name, 'ru');
  });
}
