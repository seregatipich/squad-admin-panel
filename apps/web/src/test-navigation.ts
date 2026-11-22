/**
 * The one controllable stand-in for `next/navigation`, installed for every test file by
 * `src/test-setup.ts`. A test sets what the hooks return with `setPathname` and
 * `setSearchParams`, and asserts on `router` and `redirect`; `resetNavigation` (run before each test)
 * puts everything back, so no file needs its own `vi.mock('next/navigation')`. That keeps the file
 * in the shared Vitest project, which reuses one module graph per worker (`vitest.config.ts`).
 * Test-only: nothing in the app imports this.
 */
import { vi } from 'vitest';

/** The object `useRouter()` returns: the same instance for every call, like Next's router. */
export const router = {
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  back: vi.fn(),
  forward: vi.fn(),
  prefetch: vi.fn(),
};

/** `redirect()` does nothing by default; a test that needs Next's abort sets an implementation that throws. */
export const redirect = vi.fn();

/** `notFound()` does nothing by default; a test that needs Next's abort sets an implementation that throws. */
export const notFound = vi.fn();

let pathname = '/';
let searchParams = new URLSearchParams();

export const useRouter = () => router;
export const usePathname = () => pathname;
export const useSearchParams = () => searchParams;

/** Sets what `usePathname()` returns until the end of the test. */
export function setPathname(next: string): void {
  pathname = next;
}

/** Sets what `useSearchParams()` returns until the end of the test; a string omits the leading `?`. */
export function setSearchParams(next: ConstructorParameters<typeof URLSearchParams>[0]): void {
  searchParams = new URLSearchParams(next);
}

/** Back to the defaults: path `/`, no search params, and the spies without calls or implementations. */
export function resetNavigation(): void {
  pathname = '/';
  searchParams = new URLSearchParams();
  for (const spy of [...Object.values(router), redirect, notFound]) spy.mockReset();
}
