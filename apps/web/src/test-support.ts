/**
 * Small builders the component and page tests share, so a test file does not
 * carry its own copy of them. Test-only: nothing in the app imports this.
 */
import { ApiError } from '@/lib/api';
import type { Me } from '@/lib/session-model';

/** A JSON `Response`, the shape a stubbed `fetch` answers with. */
export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

/** An {@link ApiError} for a non-2xx answer; a string `body` is sent verbatim, anything else as JSON. */
export function apiError(status: number, body: unknown): ApiError {
  return new ApiError('/api/v1/x', status, typeof body === 'string' ? body : JSON.stringify(body));
}

/** A promise settled from outside, to hold a request in flight while a test asserts or to fail it late. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A signed-in operator holding exactly `permissions` (real backend codes), for `MeProvider`. */
export function meWith(permissions: string[]): Me {
  return {
    player_id: '1',
    steam_id64: null,
    canonical_name: 'Тест',
    avatar_url: null,
    permissions,
    squad_permissions: [],
  };
}
