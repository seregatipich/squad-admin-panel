/**
 * Types of the `@local-mocks/*` seam. Only webpack resolves the specifier
 * (`next.config.mjs`: the uncommitted `.local-mocks/` in mock mode, the stubs
 * beside this file otherwise). A tsconfig `paths` entry would be applied by
 * Next's resolver before the alias and pin the stub, so the types live here.
 */
declare module '@local-mocks/node' {
  export const server: import('./node').MockServer | null;
}

declare module '@local-mocks/browser' {
  export function startMockWorker(): Promise<void>;
}
