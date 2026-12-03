/**
 * Stand-in for `apps/web/.local-mocks/node.ts` (never committed). `next.config.mjs`
 * aliases `@local-mocks` to that folder only in mock mode when it exists, and
 * to this one otherwise, so the build never depends on the missing folder. The
 * types here are the contract the real module must meet.
 */
export interface MockServer {
  listen(options: { onUnhandledRequest: 'bypass' | 'warn' | 'error' }): void;
  close(): void;
}

/** No mock server outside mock mode. */
export const server: MockServer | null = null;
