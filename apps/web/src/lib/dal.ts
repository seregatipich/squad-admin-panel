import 'server-only';
import {
  type ApiClient,
  createApiClient,
  isMeView,
  isMyPermissionsView,
  type MeView,
  type MyPermissionsView,
} from '@squad/api-client';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { API_TIMEOUT_MS, ApiError, ApiResponseError, appOrigin, serverApiUrl } from './api';
import { keepMockIntercepting, mockCookiePairs, mockSessionActive } from './api-mode';
import { type Me, toMe } from './session-model';

export type { Me } from './session-model';
export { parseMe } from './session-model';

export const SESSION_COOKIE = '__Host-sid';

/**
 * The typed backend client for one server render: forwards the operator's
 * `__Host-sid` cookie and, when `APP_ORIGIN` is set, the `Origin` the backend's
 * CSRF check wants on mutations.
 */
export function serverApiClient(
  sessionToken: string | undefined,
  extraCookies: string[] = [],
): ApiClient {
  keepMockIntercepting();
  const origin = appOrigin();
  const cookie = [...(sessionToken ? [`${SESSION_COOKIE}=${sessionToken}`] : []), ...extraCookies];
  return createApiClient({
    baseUrl: `${serverApiUrl()}/api/v1`,
    headers: {
      ...(cookie.length > 0 ? { cookie: cookie.join('; ') } : {}),
      accept: 'application/json',
      ...(origin ? { origin } : {}),
    },
  });
}

/**
 * The `cookie` header a server render forwards to the backend through
 * `apiFetch`: `__Host-sid`, plus the `mock-*` switches in mock mode only.
 */
export async function forwardedCookieHeader(): Promise<string> {
  keepMockIntercepting();
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  return [...(token ? [`${SESSION_COOKIE}=${token}`] : []), ...mockCookiePairs(jar.getAll())].join(
    '; ',
  );
}

/** `null` for "no session" (401/403), the body otherwise; other failures throw. */
async function read<T>(
  path: '/me' | '/me/permissions',
  answer: Promise<{ data?: unknown; error?: unknown; response: Response }>,
  isBody: (body: unknown) => body is T,
): Promise<T | null> {
  const { data, error, response } = await answer;
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) return null;
    const text =
      typeof error === 'string' ? error : error === undefined ? '' : JSON.stringify(error);
    throw new ApiError(`/api/v1${path}`, response.status, text);
  }
  if (!isBody(data)) throw new ApiResponseError(`/api/v1${path}`, 'unexpected shape');
  return data;
}

/**
 * Current operator, resolved through `GET /api/v1/me` and
 * `GET /api/v1/me/permissions` once per render and mapped onto {@link Me}.
 *
 * Returns `null` only when there is no session: no cookie, or the API rejects
 * it with 401/403. Any other failure (5xx, network error, timeout) is thrown so
 * the route's error boundary shows an outage instead of a fake logout.
 *
 * @throws {ApiError} The API failed with a status other than 401/403.
 * @throws {ApiResponseError} A 2xx body of the wrong shape.
 * @throws {Error} The request failed or timed out before a response arrived.
 */
export const getSession = cache(async (): Promise<Me | null> => {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  // Mock mode only: the local mock's session needs no `__Host-sid` (it cannot be stored on
  // http://localhost) and reads its switches from the `mock-*` cookies.
  if (!token && !mockSessionActive(jar.get('mock-auth')?.value)) return null;
  const client = serverApiClient(token, mockCookiePairs(jar.getAll()));
  const signal = AbortSignal.timeout(API_TIMEOUT_MS);
  const [me, permissions] = await Promise.all([
    read<MeView>('/me', client.GET('/me', { signal }), isMeView),
    read<MyPermissionsView>(
      '/me/permissions',
      client.GET('/me/permissions', { signal }),
      isMyPermissionsView,
    ),
  ]);
  if (!me || !permissions) return null;
  return toMe(me, permissions);
});

/**
 * Like {@link getSession}, but redirects to `/login` when there is no session.
 *
 * @throws Whatever {@link getSession} throws on an API outage.
 */
export async function requireSession(): Promise<Me> {
  const me = await getSession();
  if (!me) redirect('/login');
  return me;
}
