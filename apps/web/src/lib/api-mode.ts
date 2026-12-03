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

/** What `instrumentation.ts` leaves for {@link keepMockIntercepting}. */
export interface MockServerHandle {
  server: { listen(options: { onUnhandledRequest: 'bypass' }): void; close(): void };
  /** `globalThis.fetch` right after the server started intercepting. */
  fetch: typeof fetch;
}

const MOCK_HANDLE = Symbol.for('squad.local-mocks.server');

/** Called once by `instrumentation.ts` after `server.listen()`. */
export function rememberMockServer(server: MockServerHandle['server']): void {
  (globalThis as Record<symbol, MockServerHandle | undefined>)[MOCK_HANDLE] = {
    server,
    fetch: globalThis.fetch,
  };
}

/**
 * Mock mode only. The dev server restores its original `fetch` on every
 * server-side recompile, which silently drops the MSW interception installed
 * at start; this re-installs it when `globalThis.fetch` is no longer the one
 * MSW left. A no-op in real mode and when nothing changed.
 */
export function keepMockIntercepting(): void {
  if (!isMockMode()) return;
  const handle = (globalThis as Record<symbol, MockServerHandle | undefined>)[MOCK_HANDLE];
  if (!handle || globalThis.fetch === handle.fetch) return;
  handle.server.close();
  handle.server.listen({ onUnhandledRequest: 'bypass' });
  handle.fetch = globalThis.fetch;
}
