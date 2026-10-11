import { fileURLToPath } from 'node:url';

// Read when the config is evaluated: `next dev` sees the live environment, but
// `next build` freezes it into `routes-manifest.json`, so a different `API_URL`
// at container start does not move the rewrites below. Server-side fetches
// (`src/lib/api.ts`) read `API_URL` at runtime and are not affected.
const apiUrl = process.env.API_URL ?? 'http://api:3000';

/**
 * Cache-Control of the files served from `public/`, which carry no content
 * hash in their URL (Next sends them `max-age=0`, so every page load
 * revalidates each kit icon and monaco module). The kit icons and the vendored
 * monaco (`scripts/sync-monaco.mjs`) change only with a release, so a day of
 * freshness plus a stale-while-revalidate week is safe: a release is picked up
 * on the next revalidation without ever mixing monaco versions for long.
 * `theme-init.js` blocks the first paint and must follow the snapshot format
 * the theme customizer writes, so it stays short-lived.
 */
const staticAssetCacheHeaders = [
  {
    source: '/kits/:path*',
    headers: [
      { key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' },
    ],
  },
  {
    source: '/monaco/:path*',
    headers: [
      { key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' },
    ],
  },
  {
    source: '/theme-init.js',
    headers: [
      { key: 'Cache-Control', value: 'public, max-age=3600, stale-while-revalidate=86400' },
    ],
  },
];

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
  // The web image build sits on the path of every `dev` deploy, and its type
  // check and lint only repeat dedicated gates: `turbo run typecheck` and
  // `biome check` run in the local pre-push checklist and in ci on master.
  // This package's typecheck runs `next typegen` before `tsc --noEmit`, so
  // it still checks page and layout exports against the generated route types
  // the way the build did. Skipping both here cuts that time from every image
  // build.
  typescript: { ignoreBuildErrors: true },
  // The panel renders no `next/image`, so the `/_next/image` optimizer (and
  // the sharp/libheif decoding behind it) would only be reachable attack
  // surface. With `unoptimized` Next serves no optimizer endpoint at all (#22).
  images: { unoptimized: true },
  // `next dev` resolves the workspace packages to their TypeScript source (the
  // `development` export condition), whose relative imports are spelled `./x.js`.
  // Without this alias webpack looks for a literal .js file and `pnpm dev:app`
  // would need `pnpm build` first. Production builds keep resolving `dist`.
  // Next 16 defaults to Turbopack, which ignores this hook; `dev` and `build`
  // therefore pass `--webpack` (apps/web/package.json).
  webpack(config, { dev }) {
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
  // `no-referrer` rather than `strict-origin-when-cross-origin`: appeal links
  // carry their token in the path (`/appeal/<token>`), and same-origin
  // navigations would otherwise send the full URL as the Referer. The API's
  // CSRF guard does not need it (it reads `Origin` / `Sec-Fetch-Site`).
  // HSTS omits `includeSubDomains` and `preload`: those are irreversible-ish
  // commitments the operator makes for the whole domain, not the panel.
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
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
  // (docker/Caddyfile), so these rules never see production traffic.
  async rewrites() {
    return [
      { source: '/api/:path*', destination: `${apiUrl}/api/:path*` },
      { source: '/health', destination: `${apiUrl}/health` },
    ];
  },
  async redirects() {
    return [
      { source: '/players', destination: '/all-players', permanent: true },
      { source: '/players/:path*', destination: '/all-players/:path*', permanent: true },
      { source: '/roles', destination: '/settings/groups', permanent: true },
      { source: '/roles/:path*', destination: '/settings/groups', permanent: true },
    ];
  },
};
