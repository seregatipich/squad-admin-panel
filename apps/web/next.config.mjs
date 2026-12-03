import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/*
 * Environment (runtime unless noted):
 * - API_URL      — where the Next server reaches garnison-backend for SSR and the dev `/api`
 *                  rewrite, e.g. `https://168-113-195-63.sslip.io` (the public origin; no socket).
 *                  Read at runtime by `src/lib/api.ts`; the rewrite below freezes it at build.
 * - APP_ORIGIN   — the panel's public origin. SSR mutations send it as `Origin` (the backend's
 *                  CSRF check) and the CSP allows `wss://<its host>` for `/api/v1/ws`.
 * - NEXT_PUBLIC_API_MODE=mock — build time, dev only: answer `/api/v1` from `.local-mocks/`
 *                  (never committed). Unset in every release build.
 * - PORT / HOSTNAME — the standalone `server.js` listen address (e.g. 3100 / 127.0.0.1).
 */

// Read when the config is evaluated: `next dev` sees the live environment, but
// `next build` freezes it into `routes-manifest.json`, so a different `API_URL`
// at container start does not move the rewrites below. Server-side fetches
// (`src/lib/api.ts`) read `API_URL` at runtime and are not affected.
const apiUrl = process.env.API_URL ?? 'http://api:3000';

/**
 * `@local-mocks/*` (see `src/instrumentation.ts`, `src/components/MockBoot.tsx`): the
 * uncommitted mock folder in mock mode when it exists, a committed stub otherwise, so a
 * release build never sees `.local-mocks/` or `msw`.
 */
const localMocksDir = fileURLToPath(new URL('./.local-mocks', import.meta.url));
const localMocks =
  process.env.NEXT_PUBLIC_API_MODE === 'mock' && existsSync(localMocksDir)
    ? localMocksDir
    : fileURLToPath(new URL('./src/lib/local-mocks-absent', import.meta.url));

/**
 * Cache-Control of the files served from `public/`, which carry no content
 * hash in their URL (Next sends them `max-age=0`, so every page load
 * revalidates each icon, map preview and monaco module). The kit icons, the
 * game images (`public/{maps,weapons,vehicles}`, docs/components/web/game-assets.md),
 * the sounds (`public/audio`) and the vendored monaco
 * (`scripts/sync-monaco.mjs`) change only with a release, so a day of
 * freshness plus a stale-while-revalidate week is safe: a release is picked up
 * on the next revalidation without ever mixing monaco versions for long.
 */
const STATIC_ASSET_CACHE_CONTROL = 'public, max-age=86400, stale-while-revalidate=604800';
const staticAssetCacheHeaders = ['kits', 'maps', 'weapons', 'vehicles', 'audio', 'monaco'].map(
  (folder) => ({
    source: `/${folder}/:path*`,
    headers: [{ key: 'Cache-Control', value: STATIC_ASSET_CACHE_CONTROL }],
  }),
);

/** @type {import('next').NextConfig} */
export default {
  reactStrictMode: true,
  // Drops the `X-Powered-By: Next.js` banner.
  poweredByHeader: false,
  // The image ships `.next/standalone`: a server.js plus only the files the
  // build traced as used, instead of the whole production node_modules. The
  // trace root is the workspace root, so the pnpm store and the workspace
  // packages' dist outside apps/web are traced too and server.js lands in
  // apps/web/. Config (rewrites, headers, redirects) is embedded in the output.
  output: 'standalone',
  outputFileTracingRoot: fileURLToPath(new URL('../..', import.meta.url)),
  // The image build sits on the path of every `dev` deploy and its type check and lint only repeat
  // dedicated gates (`turbo run typecheck`, `biome check` in the pre-push checklist and ci on master);
  // typecheck runs `next typegen` before `tsc --noEmit`, so page and layout exports are still checked
  // against the generated route types. Skipping both here shortens every image build.
  typescript: { ignoreBuildErrors: true },
  // The panel renders no `next/image`, so the `/_next/image` optimizer (and
  // the sharp/libheif decoding behind it) would only be reachable attack
  // surface. With `unoptimized` Next serves no optimizer endpoint at all.
  images: { unoptimized: true },
  // `next dev` resolves the workspace packages to their TypeScript source (the
  // `development` export condition), whose relative imports are spelled `./x.js`.
  // Without this alias webpack looks for a literal .js file and `pnpm dev:app`
  // would need `pnpm build` first. Production builds keep resolving `dist`.
  // Next 16 defaults to Turbopack, which ignores this hook; `dev` and `build`
  // therefore pass `--webpack` (apps/web/package.json).
  webpack(config, { dev }) {
    config.resolve.alias = { ...config.resolve.alias, '@local-mocks': localMocks };
    if (dev) {
      config.resolve.extensionAlias = {
        ...config.resolve.extensionAlias,
        '.js': ['.ts', '.tsx', '.js'],
      };
    }
    return config;
  },
  // Content-Security-Policy is not set here: it carries a per-request script
  // nonce, so `src/proxy.ts` builds it (`src/lib/csp.ts`) for every page.
  // HSTS, `X-Content-Type-Options` and `Referrer-Policy` are set by Caddy in front of the
  // panel. Caddy's Referrer-Policy should stay `no-referrer`: delegated upload links carry
  // their token in the path (`/upload/<token>`).
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          // HSTS, nosniff and Referrer-Policy come from Caddy on the stand; framing is
          // refused by the CSP's `frame-ancestors 'none'` (src/lib/csp.ts) and here.
          { key: 'X-Frame-Options', value: 'DENY' },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
          },
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
        ],
      },
      ...staticAssetCacheHeaders,
    ];
  },
  // Serves `pnpm dev:app`, where the browser talks to the web server only. In
  // the compose stack Caddy sends `/api/*` and `/health` straight to the api
  // (infrastructure/caddy/Caddyfile), so these rules never see production traffic.
  async rewrites() {
    return [
      { source: '/api/:path*', destination: `${apiUrl}/api/:path*` },
      // garnison-backend serves health at `/api/v1/health` only. `${apiUrl}/health` would go
      // back through Caddy to this server (Caddy sends `/health` to Next): a self-loop.
      { source: '/health', destination: `${apiUrl}/api/v1/health` },
    ];
  },
  async redirects() {
    return [
      // The panel's player pages moved from `/all-players` to `/players`. 308 keeps the query;
      // the destination has no fragment, so the browser carries `#section` across the redirect.
      { source: '/all-players', destination: '/players', permanent: true },
      { source: '/all-players/:path*', destination: '/players/:path*', permanent: true },
      { source: '/roles', destination: '/settings/groups', permanent: true },
      { source: '/roles/:path*', destination: '/settings/groups', permanent: true },
    ];
  },
};
