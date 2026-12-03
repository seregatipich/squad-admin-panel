import type { AuthFailure } from '@squad/api-client';

/** DOM event the shell's `AuthFailureHandler` listens to. */
export const AUTH_FAILURE_EVENT = 'squad:auth-failure';

/**
 * Tells the mounted shell that the backend answered `401` (no session) or
 * `403 reauth_required` (a dangerous permission needs a fresh Steam login).
 * A no-op on the server and where no handler is mounted, so a page that
 * handles the status itself keeps doing so.
 */
export function notifyAuthFailure(failure: AuthFailure): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<AuthFailure>(AUTH_FAILURE_EVENT, { detail: failure }));
}
