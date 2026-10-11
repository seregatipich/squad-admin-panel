import { describe, expect, it } from 'vitest';

import nextConfig from '../next.config.mjs';

async function getHeaderEntries() {
  if (typeof nextConfig.headers !== 'function') {
    throw new Error('next.config.mjs default export is missing an async headers() function');
  }
  return nextConfig.headers();
}

describe('next.config.mjs headers()', () => {
  it("sets X-Content-Type-Options and X-Frame-Options on every route '/(.*)'", async () => {
    const entries = await getHeaderEntries();
    const base = entries.find((entry) => entry.source === '/(.*)');

    expect(base?.headers).toEqual(
      expect.arrayContaining([
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'X-Frame-Options', value: 'DENY' },
      ]),
    );
  });

  it('sets HSTS, Referrer-Policy, Permissions-Policy and COOP on every route', async () => {
    const entries = await getHeaderEntries();
    const base = entries.find((entry) => entry.source === '/(.*)');

    expect(base?.headers).toEqual(
      expect.arrayContaining([
        { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
        { key: 'Referrer-Policy', value: 'no-referrer' },
        {
          key: 'Permissions-Policy',
          value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
        },
        { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
      ]),
    );
  });

  it('does not commit the whole domain to HSTS (no includeSubDomains / preload)', async () => {
    const entries = await getHeaderEntries();
    const hsts = entries
      .flatMap((entry) => entry.headers)
      .find((header) => header.key === 'Strict-Transport-Security');

    expect(hsts?.value).not.toMatch(/includeSubDomains|preload/i);
  });

  it('does not advertise the framework through X-Powered-By', () => {
    expect(nextConfig.poweredByHeader).toBe(false);
  });

  // The policy carries a per-request nonce, so the proxy owns it
  // (src/lib/csp.ts, test/proxy.test.ts). A static policy here would be
  // enforced alongside it, and one with 'unsafe-inline' is what #60 (finding
  // 424) removed.
  it('sets no static Content-Security-Policy', async () => {
    const entries = await getHeaderEntries();
    const keys = entries.flatMap((entry) =>
      entry.headers.map((header) => header.key.toLowerCase()),
    );

    expect(keys).not.toContain('content-security-policy');
  });
});

describe('next.config.mjs headers() cache policy of public/ files', () => {
  async function cacheControl(source: string) {
    const entries = await getHeaderEntries();
    const entry = entries.find((candidate) => candidate.source === source);
    return entry?.headers.find((header) => header.key === 'Cache-Control')?.value;
  }

  it('lets the browser reuse kit icons and vendored monaco for a day', async () => {
    for (const source of ['/kits/:path*', '/monaco/:path*']) {
      const value = await cacheControl(source);
      expect(value).toMatch(/max-age=86400/);
      expect(value).toMatch(/stale-while-revalidate=/);
      expect(value).not.toMatch(/immutable/);
    }
  });

  it('keeps the unhashed theme bootstrap script short-lived', async () => {
    const value = await cacheControl('/theme-init.js');
    expect(value).toMatch(/max-age=3600/);
  });

  it('adds no cache policy to the catch-all route, so pages and API answers stay uncached', async () => {
    const entries = await getHeaderEntries();
    const base = entries.find((entry) => entry.source === '/(.*)');
    const keys = base?.headers.map((header) => header.key.toLowerCase()) ?? [];

    expect(keys).not.toContain('cache-control');
  });
});

describe('next.config.mjs rewrites()', () => {
  it('does not forward the operator-only /ready probe to the api (#47)', async () => {
    if (typeof nextConfig.rewrites !== 'function') {
      throw new Error('next.config.mjs default export is missing an async rewrites() function');
    }
    const rewrites = await nextConfig.rewrites();
    const sources = (Array.isArray(rewrites) ? rewrites : []).map((rule) => rule.source);
    expect(sources).toContain('/health');
    expect(sources).not.toContain('/ready');
    expect(sources).not.toContain('/metrics');
  });
});
