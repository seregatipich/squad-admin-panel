/**
 * The one seam between the players/chat/events data modules and the HTTP
 * client. Everything here forwards to the shared client in `@/lib/api`
 * (owned by the client/auth workstream); swapping it for the typed
 * `@squad/api-client` client later changes this file only.
 */
import { apiFetch, apiSend, apiStream } from '@/lib/api';

/** A path under the backend's `/api/v1` base. */
export type ApiPath = `/${string}`;

/** Query values; `undefined`, `null` and `''` are left out, arrays repeat the key. */
export type QueryValue = string | number | boolean | null | undefined;
export type Query = Readonly<Record<string, QueryValue | readonly QueryValue[]>>;

/** What every read accepts. */
export interface CallOptions {
  readonly signal?: AbortSignal;
}

const API_PREFIX = '/api/v1';

/** Encodes `query` without empty values; keys keep their insertion order. */
export function encodeQuery(query: Query = {}): string {
  const params = new URLSearchParams();
  for (const [key, raw] of Object.entries(query)) {
    const values: readonly QueryValue[] = Array.isArray(raw) ? raw : [raw as QueryValue];
    for (const value of values) {
      if (value === undefined || value === null || value === '') continue;
      params.append(key, String(value));
    }
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}

/** Full client path (`/api/v1/…?…`) of a backend route. */
export function apiPath(path: ApiPath, query?: Query): string {
  return `${API_PREFIX}${path}${encodeQuery(query)}`;
}

/** JSON `GET`; throws `ApiError` for a non-2xx answer. */
export function getJson<T>(path: ApiPath, query?: Query, options: CallOptions = {}): Promise<T> {
  return apiFetch<T>(apiPath(path, query), { signal: options.signal });
}

/** JSON mutation; resolves to the decoded body (`undefined` for `204`). */
export function sendJson<T>(
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: ApiPath,
  body?: unknown,
): Promise<T> {
  return apiFetch<T>(apiPath(path), body === undefined ? { method } : { method, json: body });
}

/** A request whose success has no body (`204`, e.g. `DELETE /notes/{id}`). */
export function sendEmpty(
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: ApiPath,
  body?: unknown,
): Promise<void> {
  return apiSend(apiPath(path), body === undefined ? { method } : { method, json: body });
}

/**
 * `GET` with `Accept: application/x-ndjson`: the unread `Response` (one JSON object per line).
 * No read timeout — the caller passes `signal`.
 */
export function getNdjson(
  path: ApiPath,
  query?: Query,
  options: CallOptions = {},
): Promise<Response> {
  return apiStream(apiPath(path, query), { signal: options.signal });
}

/** `GET` with an explicit `Accept` (e.g. `text/csv`): the unread `Response`. */
export function getStream(
  path: ApiPath,
  accept: string,
  query?: Query,
  options: CallOptions = {},
): Promise<Response> {
  return apiStream(apiPath(path, query), { accept, signal: options.signal });
}

/** A backend `Page<T>` in the shape `useCursorList` pages with. */
export function toCursorPage<T>(page: {
  readonly items: readonly T[];
  readonly next_cursor: string | null;
}): {
  items: T[];
  nextCursor: string | null;
} {
  return { items: [...page.items], nextCursor: page.next_cursor };
}
