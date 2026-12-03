import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/server', () => {
  const redirect = vi.fn((url: { toString(): string }) => ({
    status: 307,
    headers: { get: (k: string) => (k === 'location' ? url.toString() : null) },
  }));
  const next = vi.fn((init?: { request?: { headers?: Headers } }) => ({
    status: 200,
    headers: new Headers(),
    forwardedRequestHeaders: init?.request?.headers,
  }));
  return { NextResponse: { redirect, next } };
});

type PassThrough = { status: number; headers: Headers; forwardedRequestHeaders?: Headers };

import { config, proxy } from '../src/proxy';

function makeRequest(pathname: string, hasCookie: boolean) {
  return {
    headers: new Headers({ accept: 'text/html' }),
    cookies: { has: (name: string) => hasCookie && name === '__Host-sid' },
    nextUrl: {
      pathname,
      search: '',
      clone() {
        let _pathname = pathname;
        const _searchParams = new URLSearchParams();
        return {
          get pathname() {
            return _pathname;
          },
          set pathname(v: string) {
            _pathname = v;
          },
          searchParams: {
            set(k: string, v: string) {
              _searchParams.set(k, v);
            },
          },
          toString() {
            return `http://localhost${_pathname}?${_searchParams.toString()}`;
          },
        };
      },
    },
  } as unknown as import('next/server').NextRequest;
}

describe('proxy', () => {
  it('redirects unauthenticated user from /dashboard to /login', () => {
    const res = proxy(makeRequest('/dashboard', false));
    expect((res as { status: number }).status).toBe(307);
  });

  it('redirects unauthenticated user from /servers/abc to /login carrying the page in ?next=', () => {
    const res = proxy(makeRequest('/servers/abc', false));
    expect((res as { status: number }).status).toBe(307);
    const location = (res as { headers: { get(k: string): string | null } }).headers.get(
      'location',
    );
    expect(location).toContain('/login');
    expect(location).toContain(`next=${encodeURIComponent('/servers/abc')}`);
  });

  it('sets redirect destination to /login', () => {
    const res = proxy(makeRequest('/audit', false));
    const location = (res as { headers: { get(k: string): string | null } }).headers.get(
      'location',
    );
    expect(location).toContain('/login');
  });

  it('passes through authenticated user without redirect', () => {
    const res = proxy(makeRequest('/dashboard', true));
    expect((res as { status: number }).status).toBe(200);
  });

  it('passes through unauthenticated request to public path', () => {
    const res = proxy(makeRequest('/login', false));
    expect((res as { status: number }).status).toBe(200);
  });

  it.each(['/stats', '/public/clans', '/public/whitelist', '/upload', '/setup'])(
    'leaves the public page %s reachable without a session',
    (pathname) => {
      const res = proxy(makeRequest(pathname, false));
      expect((res as { status: number }).status).toBe(200);
    },
  );

  it('matches whole path segments, not string prefixes', () => {
    const res = proxy(makeRequest('/auditing-guide', false));
    expect((res as { status: number }).status).toBe(200);
  });

  // The list of redirected prefixes is hand-kept; this pins it to the real route
  // folders, so a new top-level page cannot silently depend on the layout alone.
  it('redirects every top-level route folder of the session-gated groups', () => {
    const appDir = fileURLToPath(new URL('../src/app/', import.meta.url));
    const groups = ['(dashboard)', '(dashboard)/(account)', '(me)'];
    const segments = groups.flatMap((group) =>
      readdirSync(`${appDir}${group}`, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('('))
        .map((entry) => entry.name),
    );

    expect(segments.length).toBeGreaterThan(10);
    for (const segment of segments) {
      const res = proxy(makeRequest(`/${segment}`, false));
      expect({ segment, status: (res as { status: number }).status }).toEqual({
        segment,
        status: 307,
      });
    }
  });
});

describe('Content-Security-Policy (#60, finding 424)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('sends a nonce policy without inline scripts in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const res = proxy(makeRequest('/dashboard', true)) as unknown as PassThrough;

    const policy = res.headers.get('content-security-policy') ?? '';
    expect(policy).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic';/);
    expect(policy).not.toMatch(/script-src [^;]*'unsafe-inline'/);
  });

  it('forwards the same nonce to the render so Next.js stamps its inline scripts', () => {
    const res = proxy(makeRequest('/login', false)) as unknown as PassThrough;

    const nonce = res.forwardedRequestHeaders?.get('x-nonce');
    expect(nonce).toBeTruthy();
    expect(res.forwardedRequestHeaders?.get('content-security-policy')).toContain(
      `'nonce-${nonce}'`,
    );
    expect(res.headers.get('content-security-policy')).toBe(
      res.forwardedRequestHeaders?.get('content-security-policy'),
    );
    expect(res.forwardedRequestHeaders?.get('accept')).toBe('text/html');
  });

  it('issues a fresh nonce per request', () => {
    const first = proxy(makeRequest('/login', false)) as unknown as PassThrough;
    const second = proxy(makeRequest('/login', false)) as unknown as PassThrough;

    expect(first.forwardedRequestHeaders?.get('x-nonce')).not.toBe(
      second.forwardedRequestHeaders?.get('x-nonce'),
    );
  });

  it('gives every page the Monaco and avatar directives', () => {
    const res = proxy(makeRequest('/servers/abc/configs', true)) as unknown as PassThrough;

    expect(res.headers.get('content-security-policy')).toContain("worker-src 'self' blob:");
  });

  it("restricts form submissions to the panel's own origin", () => {
    const res = proxy(makeRequest('/login', false)) as unknown as PassThrough;

    expect(res.headers.get('content-security-policy')).toContain("form-action 'self'");
  });
});

describe('config.matcher', () => {
  const [entry] = config.matcher;
  const pattern = new RegExp(`^${entry?.source}$`);

  it('covers every page, including routes outside the session-redirect prefixes', () => {
    for (const path of [
      '/',
      '/login',
      '/dashboard',
      '/matches',
      '/servers/abc/configs',
      '/stats',
    ]) {
      expect(pattern.test(path)).toBe(true);
    }
  });

  it('skips the API, health probes and build assets', () => {
    for (const path of [
      '/api/v1/ws/live',
      '/health',
      '/ready',
      '/_next/static/chunks/main.js',
      '/_next/image',
      '/favicon.ico',
    ]) {
      expect(pattern.test(path)).toBe(false);
    }
  });

  it('skips the static files from public/, which are no pages', () => {
    for (const path of [
      '/kits/medic.png',
      '/maps/Gorodok.webp',
      '/weapons/ak74m.webp',
      '/vehicles/map_tank.webp',
      '/audio/alert.m4a',
      '/monaco/vs/loader.js',
      '/monaco/vs/editor/editor.main.js',
    ]) {
      expect(pattern.test(path)).toBe(false);
    }
  });

  it('still covers pages whose names merely start like a static folder', () => {
    for (const path of ['/kitsune', '/monaco-settings', '/maps', '/weaponsmith', '/audiobook']) {
      expect(pattern.test(path)).toBe(true);
    }
  });

  it('skips router prefetches, which render no document', () => {
    expect(entry?.missing).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: 'next-router-prefetch' })]),
    );
  });
});
