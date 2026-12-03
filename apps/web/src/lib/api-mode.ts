/**
 * `NEXT_PUBLIC_API_MODE=mock` switches the dev server to the local MSW mock of
 * garnison-backend (`apps/web/.local-mocks/`, never committed). Next inlines
 * the variable at build time, so a release build (without it) carries none of
 * the mock-only branches.
 */
export function isMockMode(): boolean {
  return process.env.NEXT_PUBLIC_API_MODE === 'mock';
}

/** Cookie name prefix of the mock's switches (`mock-auth`, `mock-role`, `mock-reauth`). */
const MOCK_COOKIE_PREFIX = 'mock-';

/**
 * The mock's switch cookies as `name=value` pairs, for server-side requests in
 * mock mode only; always empty in real mode, so no extra cookie ever reaches
 * the real backend.
 */
export function mockCookiePairs(cookies: Iterable<{ name: string; value: string }>): string[] {
  if (!isMockMode()) return [];
  const pairs: string[] = [];
  for (const { name, value } of cookies) {
    if (name.startsWith(MOCK_COOKIE_PREFIX)) pairs.push(`${name}=${value}`);
  }
  return pairs;
}

/**
 * Whether the mock treats this browser as signed in: its session is active by
 * default (a `__Host-` cookie cannot be stored on `http://localhost`) unless
 * `mock-auth=off`.
 */
export function mockSessionActive(mockAuthCookie: string | undefined): boolean {
  return isMockMode() && mockAuthCookie !== 'off';
}
