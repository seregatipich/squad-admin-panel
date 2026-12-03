import { describe, expect, it, vi } from 'vitest';

vi.mock('next/server', () => {
  // biome-ignore lint/complexity/noStaticOnlyClass: mirrors the static-only API of NextResponse
  class MockNextResponse {
    static redirect(url: URL) {
      return { type: 'redirect', url: url.toString() };
    }
    static next() {
      return { type: 'next', headers: new Headers() };
    }
  }
  return { NextResponse: MockNextResponse };
});

import { config, proxy } from './proxy';

function makeRequest(pathname: string, hasCookie: boolean, search = '', mockAuth?: string) {
  return {
    headers: new Headers(),
    cookies: {
      has: (name: string) => (name === '__Host-sid' ? hasCookie : false),
      get: (name: string) => (name === 'mock-auth' && mockAuth ? { value: mockAuth } : undefined),
    },
    nextUrl: {
      pathname,
      search,
      clone: () => {
        const url = new URL(`http://localhost${pathname}`);
        return url;
      },
    },
  } as never;
}

describe('proxy', () => {
  it('redirects unauthenticated requests to protected paths', () => {
    const res = proxy(makeRequest('/dashboard', false));
    expect(res.type).toBe('redirect');
    expect(new URL(res.url).pathname).toBe('/login');
    expect(new URL(res.url).searchParams.get('next')).toBe('/dashboard');
  });

  it('carries the requested path and query as `next` for the return trip', () => {
    const res = proxy(makeRequest('/servers/abc', false, '?tab=events'));
    expect(new URL(res.url).searchParams.get('next')).toBe('/servers/abc?tab=events');
    expect(new URL(res.url).origin).toBe('http://localhost');
  });

  it('lets the mock-mode session through without __Host-sid unless mock-auth=off', () => {
    vi.stubEnv('NEXT_PUBLIC_API_MODE', 'mock');
    try {
      const signedIn = makeRequest('/dashboard', false);
      expect(proxy(signedIn).type).toBe('next');
      const signedOut = makeRequest('/dashboard', false, '', 'off');
      expect(proxy(signedOut).type).toBe('redirect');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('passes through authenticated requests', () => {
    const res = proxy(makeRequest('/dashboard', true));
    expect(res.type).toBe('next');
  });

  it('passes through requests to unprotected paths', () => {
    const res = proxy(makeRequest('/login', false));
    expect(res.type).toBe('next');
  });

  it('redirects /servers without cookie', () => {
    const res = proxy(makeRequest('/servers/abc', false));
    expect(res.type).toBe('redirect');
  });

  it('exports config with matcher array', () => {
    expect(config.matcher).toBeDefined();
    expect(Array.isArray(config.matcher)).toBe(true);
    expect(config.matcher.length).toBeGreaterThan(0);
  });
});
