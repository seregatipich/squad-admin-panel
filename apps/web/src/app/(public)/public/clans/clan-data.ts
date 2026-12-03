import { ApiError, apiFetch } from '@/lib/api';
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

/**
 * The first page of the anonymous clan directory (`GET /public/clans`, cached with an `ETag`;
 * the backend's default page of 50). `cursor`/`limit` stay unsent until `api-contract.json` lists
 * the route's `ListQuery`. Relays the visitor's IP so the API rate-limits each visitor.
 */
export async function getPublicClans(): Promise<PublicClanPage> {
  return apiFetch<PublicClanPage>('/api/v1/public/clans', {
    headers: await forwardedClientHeaders(),
  });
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
