/**
 * The error envelope every garnison-backend answer uses for a non-2xx status
 * (`crates/panel/src/core/error.rs`, `ErrorBody`).
 */
export interface ErrorBody {
  /** Stable `snake_case` code clients branch on, e.g. `unauthenticated`. */
  readonly code: string;
  /** Human-readable text (English, from the backend). */
  readonly message: string;
  /** Extra structured data; `null` when there is none. */
  readonly details: unknown;
  /** Same value as the `x-request-id` response header. */
  readonly request_id: string | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Checks that a decoded body is an {@link ErrorBody}. */
export function isErrorBody(value: unknown): value is ErrorBody {
  return (
    isRecord(value) &&
    typeof value.code === 'string' &&
    typeof value.message === 'string' &&
    'details' in value &&
    (value.request_id === null || typeof value.request_id === 'string')
  );
}

/** Codes the frontend branches on; the backend may send others. */
export const ERROR_CODES = {
  unauthenticated: 'unauthenticated',
  reauthRequired: 'reauth_required',
  forbidden: 'forbidden',
  routeNotFound: 'route_not_found',
  rateLimited: 'rate_limited',
  /** `403`: a dangerous action from a player token or service account (needs a session). */
  dangerousRequiresSession: 'dangerous_requires_session',
  /** `403`: a mutation whose `Origin` is not the panel's origin (CSRF guard). */
  csrfOriginMismatch: 'csrf_origin_mismatch',
  /** `400`: `limit` outside `1..=max` for a paged list. */
  invalidLimit: 'invalid_limit',
  /** `400`: an unknown or tampered `cursor`. */
  invalidCursor: 'invalid_cursor',
} as const;

/**
 * An answer that the shell must act on instead of the page:
 * - `unauthenticated` — `401`: no session or it expired; go to `/login`;
 * - `reauth_required` — `403 reauth_required`: a `dangerous` permission needs a
 *   Steam login younger than 15 minutes; offer to log in again.
 */
export type AuthFailure =
  | { readonly kind: 'unauthenticated' }
  | { readonly kind: 'reauth_required' };

/**
 * Classifies an error answer. A `401` is always `unauthenticated`, whatever the
 * body; a `403` is `reauth_required` only with that code (any other `403` is a
 * plain missing permission the page shows itself).
 */
export function classifyAuthFailure(status: number, body: unknown): AuthFailure | null {
  if (status === 401) return { kind: 'unauthenticated' };
  if (status === 403 && isErrorBody(body) && body.code === ERROR_CODES.reauthRequired) {
    return { kind: 'reauth_required' };
  }
  return null;
}

/** Parses an error response text into an {@link ErrorBody}; `null` when it is not one. */
export function parseErrorBody(text: string): ErrorBody | null {
  if (!text) return null;
  try {
    const body: unknown = JSON.parse(text);
    return isErrorBody(body) ? body : null;
  } catch {
    return null;
  }
}
