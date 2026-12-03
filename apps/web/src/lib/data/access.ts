/**
 * Classifies a failed read of the players/chat/events screens, so a page can
 * tell «нет права» and «нужен свежий вход» from an outage instead of showing
 * every answer as «Сервер вернул ошибку».
 */
import { ApiError } from '@/lib/api';
import { describeLoadError } from '@/lib/load-error';

export type LoadFailure =
  /** `403 forbidden`: the caller lacks `permission` (on that server). */
  | { readonly kind: 'forbidden'; readonly permission: string | null }
  /** `403 reauth_required`: a dangerous permission needs a Steam login younger than 15 minutes. */
  | { readonly kind: 'reauth'; readonly permission: string | null }
  /** `401`: no session (the shell redirects; the page only explains). */
  | { readonly kind: 'unauthenticated' }
  /** `400` with a filter the backend refused (`invalid_args`, `date_range_too_long`, …). */
  | { readonly kind: 'invalid'; readonly code: string; readonly message: string }
  /** Anything else: outage, timeout, malformed body. */
  | { readonly kind: 'error'; readonly message: string; readonly requestId: string | null };

function permissionOf(details: unknown): string | null {
  if (typeof details !== 'object' || details === null || !('permission' in details)) return null;
  return typeof details.permission === 'string' ? details.permission : null;
}

export function classifyLoadFailure(error: unknown): LoadFailure {
  if (error instanceof ApiError) {
    const body = error.errorBody();
    if (error.status === 401) return { kind: 'unauthenticated' };
    if (error.status === 403 && body?.code === 'reauth_required') {
      return { kind: 'reauth', permission: permissionOf(body.details) };
    }
    if (error.status === 403 && body?.code === 'forbidden') {
      return { kind: 'forbidden', permission: permissionOf(body.details) };
    }
    if (error.status === 400 && body)
      return { kind: 'invalid', code: body.code, message: body.message };
    return {
      kind: 'error',
      message: describeLoadError(error),
      requestId: body?.request_id ?? null,
    };
  }
  return { kind: 'error', message: describeLoadError(error), requestId: null };
}
