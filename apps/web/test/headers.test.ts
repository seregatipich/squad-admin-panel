import { describe, expect, it } from 'vitest';

import nextConfig from '../next.config.mjs';

async function getHeaderEntries() {
  if (typeof nextConfig.headers !== 'function') {
    throw new Error('next.config.mjs default export is missing an async headers() function');
  }
  return nextConfig.headers();
}

describe('next.config.mjs headers()', () => {
  it("sets X-Frame-Options, Permissions-Policy and COOP on every route '/(.*)'", async () => {
    const entries = await getHeaderEntries();
    const base = entries.find((entry) => entry.source === '/(.*)');

    expect(base?.headers).toEqual(
      expect.arrayContaining([
        { key: 'X-Frame-Options', value: 'DENY' },
        {
          key: 'Permissions-Policy',
          value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
        },
        { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
      ]),
    );
  });

  // Caddy in front of the panel sets these; a second copy from Next would duplicate them.
  it('leaves HSTS, nosniff and Referrer-Policy to Caddy', async () => {
    const entries = await getHeaderEntries();
    const keys = entries.flatMap((entry) =>
      entry.headers.map((header) => header.key.toLowerCase()),
    );

    expect(keys).not.toContain('strict-transport-security');
    expect(keys).not.toContain('x-content-type-options');
    expect(keys).not.toContain('referrer-policy');
  });

  it('does not advertise the framework through X-Powered-By', () => {
    expect(nextConfig.poweredByHeader).toBe(false);
  });

  // The policy carries a per-request nonce, so the proxy owns it
  // (src/lib/csp.ts, test/proxy.test.ts). A static policy here would be
  // enforced alongside it, and one with 'unsafe-inline' would defeat the nonce.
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

  it('lets the browser reuse kit icons, game images, sounds and vendored monaco for a day', async () => {
    for (const folder of ['kits', 'maps', 'weapons', 'vehicles', 'audio', 'monaco']) {
      const source = `/${folder}/:path*`;
      const value = await cacheControl(source);
      expect(value).toMatch(/max-age=86400/);
      expect(value).toMatch(/stale-while-revalidate=/);
      expect(value).not.toMatch(/immutable/);
    }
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
    const health = (Array.isArray(rewrites) ? rewrites : []).find(
      (rule) => rule.source === '/health',
    );
    // `${API_URL}/health` loops through Caddy back to Next; the backend's route is /api/v1/health.
    expect(health?.destination).toMatch(/\/api\/v1\/health$/);
    expect(sources).not.toContain('/ready');
    expect(sources).not.toContain('/metrics');
  });
});
