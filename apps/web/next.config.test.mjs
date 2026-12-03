import { describe, expect, it } from 'vitest';
import nextConfig from './next.config.mjs';

describe('next.config redirects', () => {
  it('sends legacy /roles routes to /settings/groups with a permanent redirect', async () => {
    const redirects = await nextConfig.redirects();
    expect(redirects).toContainEqual({
      source: '/roles',
      destination: '/settings/groups',
      permanent: true,
    });
    expect(redirects).toContainEqual({
      source: '/roles/:path*',
      destination: '/settings/groups',
      permanent: true,
    });
  });

  it('permanently redirects /all-players and nested paths to /players (query is passed on by Next)', async () => {
    const redirects = await nextConfig.redirects();
    expect(redirects).toContainEqual({
      source: '/all-players',
      destination: '/players',
      permanent: true,
    });
    expect(redirects).toContainEqual({
      source: '/all-players/:path*',
      destination: '/players/:path*',
      permanent: true,
    });
    // A destination without `?` or `#` lets Next append the original query and the browser keep the fragment.
    for (const rule of redirects.filter((r) => r.source.startsWith('/all-players'))) {
      expect(rule.destination).not.toMatch(/[?#]/);
      expect(rule.has).toBeUndefined();
    }
  });

  it('no longer redirects /players away', async () => {
    const redirects = await nextConfig.redirects();
    expect(redirects.some((r) => r.source === '/players' || r.source === '/players/:path*')).toBe(
      false,
    );
  });
});

describe('next.config webpack', () => {
  it('maps .js imports to TypeScript source in dev so workspace packages resolve without a build', () => {
    const config = nextConfig.webpack(
      { resolve: { extensionAlias: { '.mjs': ['.mts'] } } },
      { dev: true },
    );

    expect(config.resolve.extensionAlias).toEqual({
      '.mjs': ['.mts'],
      '.js': ['.ts', '.tsx', '.js'],
    });
  });

  it('leaves production builds, which resolve the packages built into dist, untouched', () => {
    const config = nextConfig.webpack({ resolve: {} }, { dev: false });

    expect(config.resolve.extensionAlias).toBeUndefined();
  });
});
