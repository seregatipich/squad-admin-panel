const PLAYER_SORT_KEYS = ['nickname', 'last_seen', 'created', 'total_time'] as const;
export type PlayerSortKey = (typeof PLAYER_SORT_KEYS)[number];
type SortDir = 'asc' | 'desc';

export interface PlayerSortState {
  key: PlayerSortKey;
  dir: SortDir;
}

/** Server default: the ordering `GET /api/v1/players` applies with no params. */
export const DEFAULT_SORT_STATE: PlayerSortState = { key: 'last_seen', dir: 'desc' };

/** First-click direction per column: names read best A-to-Z, magnitudes best-first. */
const COLUMN_DEFAULT_DIR: Record<PlayerSortKey, SortDir> = {
  nickname: 'asc',
  last_seen: 'desc',
  created: 'desc',
  total_time: 'desc',
};

/**
 * Clicking the active column flips its direction; any other column starts at its default.
 * Two-state: the server always applies an `ORDER BY`, so there is no "unsorted" state.
 *
 * @param current - The sort currently applied to the list.
 * @param clicked - The column whose header was clicked.
 * @returns The sort state to apply next.
 */
export function nextSortState(current: PlayerSortState, clicked: PlayerSortKey): PlayerSortState {
  if (current.key === clicked) {
    return { key: clicked, dir: current.dir === 'asc' ? 'desc' : 'asc' };
  }
  return { key: clicked, dir: COLUMN_DEFAULT_DIR[clicked] };
}

/**
 * Players per page of the list; equals the server's default `limit` for
 * `GET /api/v1/players`, so the first page needs no paging params.
 */
export const PLAYERS_PAGE_SIZE = 200;

/**
 * Sizes the «На странице» select offers (§2.C: 25/50). The default stays {@link PLAYERS_PAGE_SIZE}:
 * a smaller page is sent only after the viewer picks it, so the first request is unchanged.
 */
export const PLAYERS_PAGE_SIZES = [25, 50, PLAYERS_PAGE_SIZE] as const;

/**
 * Builds the `GET /api/v1/players` querystring for the current sort, filter and page.
 *
 * The server searches nickname (including name history), SteamID64 and EOS ID, so `q` is
 * sent to run the search server-side across all pages.
 *
 * @param state - The sort to request from the server.
 * @param onlyNew - When true, appends `filter=new` (players first seen in the last 7 days).
 * @param page - 1-based page number; pages after the first append `limit` and `offset`.
 * @param q - Free-text search; sent only when it is 1–64 characters after trimming,
 *   matching the API's `q` validation.
 * @param pageSize - Rows per page; a non-default size is always sent as `limit` (API: 1–500).
 * @returns The encoded querystring, always `sort` then `dir`, then optional `filter`/`q`,
 *   then `limit`/`offset` for pages after the first.
 */
export function buildPlayersListQuery(
  state: PlayerSortState,
  onlyNew: boolean,
  page = 1,
  q = '',
  pageSize: number = PLAYERS_PAGE_SIZE,
): string {
  const params = new URLSearchParams();
  params.set('sort', state.key);
  params.set('dir', state.dir);
  if (onlyNew) params.set('filter', 'new');
  if (page > 1 || pageSize !== PLAYERS_PAGE_SIZE) {
    params.set('limit', String(pageSize));
    if (page > 1) params.set('offset', String((page - 1) * pageSize));
  }
  const trimmed = q.trim();
  if (trimmed.length > 0 && trimmed.length <= 64) params.set('q', trimmed);
  return params.toString();
}

/** Everything the list page mirrors into its address bar. */
export interface PlayersViewState {
  sort: PlayerSortState;
  onlyNew: boolean;
  onlyOnline: boolean;
  page: number;
  q: string;
}

interface ParamsLike {
  get(key: string): string | null;
}

/**
 * Restores the list view from the page's search params; unknown or malformed values fall back
 * to the defaults.
 *
 * @param params - The current search params (`useSearchParams()`).
 * @returns The view state to start the page with.
 */
export function parsePlayersViewParams(params: ParamsLike): PlayersViewState {
  const key = PLAYER_SORT_KEYS.find((candidate) => candidate === params.get('sort'));
  const dir = params.get('dir');
  const pageRaw = Number.parseInt(params.get('page') ?? '1', 10);
  return {
    sort: key
      ? { key, dir: dir === 'asc' || dir === 'desc' ? dir : COLUMN_DEFAULT_DIR[key] }
      : DEFAULT_SORT_STATE,
    onlyNew: params.get('new') === '1',
    onlyOnline: params.get('online') === '1',
    page: Number.isFinite(pageRaw) && pageRaw > 0 ? pageRaw : 1,
    q: params.get('q') ?? '',
  };
}

/**
 * Serializes the list view for the page's own address bar (not the API query); defaults are omitted.
 *
 * @param state - The view to mirror into the URL.
 * @returns The querystring without the leading `?`.
 */
export function buildPlayersViewQuery(state: PlayersViewState): string {
  const params = new URLSearchParams();
  if (state.sort.key !== DEFAULT_SORT_STATE.key || state.sort.dir !== DEFAULT_SORT_STATE.dir) {
    params.set('sort', state.sort.key);
    params.set('dir', state.sort.dir);
  }
  if (state.onlyNew) params.set('new', '1');
  if (state.onlyOnline) params.set('online', '1');
  if (state.page > 1) params.set('page', String(state.page));
  if (state.q.trim() !== '') params.set('q', state.q.trim());
  return params.toString();
}
