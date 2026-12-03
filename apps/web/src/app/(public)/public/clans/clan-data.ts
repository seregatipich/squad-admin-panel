import { ApiError, apiFetch } from '@/lib/api';
import { apiPath } from '@/lib/data/transport';
import { forwardedClientHeaders } from '@/lib/forwarded-client';

/** `PublicClan` — `clans/types.rs:113`. */
export interface PublicClanSummary {
  id: number;
  tag: string;
  name: string;
  member_count: number;
}

/** `PublicClanDetail` — `clans/types.rs:136`: members by nickname only (no ids shown). */
export interface PublicClan {
  id: number;
  tag: string;
  name: string;
  members: Array<{ player_id: number; name: string | null }>;
}

export interface PublicClanPage {
  items: PublicClanSummary[];
  next_cursor: string | null;
}

/** Clans per page of the public directory (the backend allows up to 200). */
export const PUBLIC_CLANS_PAGE_LIMIT = 50;

/** Longest cursor the backend accepts (`core/pagination.rs`); a longer one is not sent. */
const MAX_CURSOR_LEN = 1024;

/**
 * One page of the anonymous clan directory (`GET /public/clans?cursor=&limit=`, cached with an
 * `ETag`). `null` when the backend refuses the cursor (`400`, e.g. a stale or edited link); other
 * failures are rethrown for the error boundary. Relays the visitor's IP so the API rate-limits
 * each visitor.
 */
export async function getPublicClans(cursor?: string | null): Promise<PublicClanPage | null> {
  if (cursor && cursor.length > MAX_CURSOR_LEN) return null;
  try {
    return await apiFetch<PublicClanPage>(
      apiPath('/public/clans', { cursor, limit: PUBLIC_CLANS_PAGE_LIMIT }),
      {
        headers: await forwardedClientHeaders(),
      },
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 400) return null;
    throw error;
  }
}

/**
 * One public clan (`GET /public/clans/{id}`). A `404` (unknown clan) or `400` (not a clan id)
 * resolves to `null`; every other failure (429, 5xx, network) is rethrown for the error boundary.
 */
export async function getPublicClan(id: string): Promise<PublicClan | null> {
  try {
    return await apiFetch<PublicClan>(`/api/v1/public/clans/${encodeURIComponent(id)}`, {
      headers: await forwardedClientHeaders(),
    });
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) return null;
    throw error;
  }
}
