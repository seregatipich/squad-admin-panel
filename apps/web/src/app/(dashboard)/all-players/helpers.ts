/**
 * «Все игроки» on garnison-backend: `GET /players` pages by cursor, newest
 * player first, with no total, no sort and no «new» filter; it filters by
 * search text and by «online now» on the server side.
 */

/** Rows per request; the backend allows up to 200 (`players/routes.rs:40`). */
export const PLAYERS_PAGE_SIZE = 50;

/** Search text the page sends: trimmed, 1–64 characters, else nothing. */
export function normalizePlayersQuery(q: string): string {
  const trimmed = q.trim();
  return trimmed.length > 0 && trimmed.length <= 64 ? trimmed : '';
}

/** Everything the list page mirrors into its address bar. */
export interface PlayersViewState {
  q: string;
  /** Only players online now (server-side `online=true`). */
  onlyOnline: boolean;
}

interface ParamsLike {
  get(key: string): string | null;
}

/**
 * Restores the list view from the page's search params. Parameters of the old
 * list (`sort`, `dir`, `new`, `page`) are ignored, so old links still open it.
 */
export function parsePlayersViewParams(params: ParamsLike): PlayersViewState {
  return {
    q: params.get('q') ?? '',
    onlyOnline: params.get('online') === '1',
  };
}

/** Serializes the view for the page's own address bar; defaults are omitted. */
export function buildPlayersViewQuery(state: PlayersViewState): string {
  const params = new URLSearchParams();
  if (state.onlyOnline) params.set('online', '1');
  if (state.q.trim() !== '') params.set('q', state.q.trim());
  return params.toString();
}
