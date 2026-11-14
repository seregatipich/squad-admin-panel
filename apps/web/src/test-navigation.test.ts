import { redirect, usePathname, useRouter, useSearchParams } from 'next/navigation';
import { describe, expect, it } from 'vitest';
import { router, setPathname, setSearchParams } from './test-navigation';

/**
 * The `next/navigation` stand-in installed by `src/test-setup.ts`: a test controls it through
 * `src/test-navigation.ts`, and it starts every test from the same defaults.
 */
describe('next/navigation test stand-in', () => {
  it('serves the values a test sets, with one router instance for every call', () => {
    setPathname('/clans');
    setSearchParams('q=alpha');
    useRouter().push('/clans/x');
    redirect('/login');

    expect(usePathname()).toBe('/clans');
    expect(useSearchParams().get('q')).toBe('alpha');
    expect(useRouter()).toBe(router);
    expect(router.push).toHaveBeenCalledWith('/clans/x');
    expect(redirect).toHaveBeenCalledWith('/login');
  });

  it('starts the next test from the defaults, whatever the previous one set', () => {
    expect(usePathname()).toBe('/');
    expect(useSearchParams().size).toBe(0);
    expect(router.push).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });
});
