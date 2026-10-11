# `web` — configuration

## Environment variables

The web container exposes a tiny surface — most config is reached via the API.

| Name | Required | Default | Environment | Description | Sensitive |
|---|---:|---|---|---|---|
| `API_URL` | no | `http://api:3000` | server | Base URL of the API for server-side fetches and the dev rewrites below. | no |
| `NODE_ENV` | no | `production` (in image) | server | Production mode of the standalone server. | no |

## Tailwind

`@tailwindcss/postcss` is wired through PostCSS in [`apps/web/postcss.config.mjs`](../../../apps/web/postcss.config.mjs). No `tailwind.config.{js,ts}` — Tailwind 4 uses the `@theme` block in [`apps/web/src/styles/globals.css`](../../../apps/web/src/styles/globals.css).

## Locale

UI strings are Russian. Don't machine-translate when editing copy unless asked.

## Listening port

`node server.js` (Next `output: 'standalone'`, bound to `HOSTNAME=0.0.0.0`, port 3000) inside the container. Caddy proxies `/` (excluding `/api/*` and the WebSocket upgrade routes) to that port over the internal compose network.

## API rewrites

`rewrites()` in [`apps/web/next.config.mjs`](../../../apps/web/next.config.mjs) forwards `/api/*` and `/health` to `API_URL`. They exist for `pnpm dev:app`, where the browser reaches only the web server. In the compose stack Caddy routes those paths directly to the api (`@api path /api/* /health` in `docker/Caddyfile`), so the rewrites carry no production traffic. `next build` freezes the `API_URL` it saw into `routes-manifest.json` (the image default is `http://api:3000`); changing `API_URL` when the container starts affects only server-side fetches in `apps/web/src/lib/api.ts`, not these rules.

## Live-bus WebSocket

The dashboard opens a single `wss://${origin}/api/v1/ws/live` socket (singleton in [`apps/web/src/lib/live-bus.ts`](../../../apps/web/src/lib/live-bus.ts)). No env var configures it — the URL is derived from `window.location`. Caddy already forwards the upgrade headers; no proxy change required.

## Security headers

`headers()` in [`apps/web/next.config.mjs`](../../../apps/web/next.config.mjs) sets `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Strict-Transport-Security: max-age=31536000` (no `includeSubDomains`/`preload`: the operator decides that for the whole domain), `Referrer-Policy: no-referrer` (appeal links carry their token in the path; the API's CSRF guard reads `Origin`/`Sec-Fetch-Site`, not `Referer`), `Permissions-Policy` denying camera, microphone, geolocation, payment and USB, and `Cross-Origin-Opener-Policy: same-origin` on every route; `poweredByHeader: false` removes `X-Powered-By`. `Content-Security-Policy` is built per request by [`apps/web/src/proxy.ts`](../../../apps/web/src/proxy.ts) with [`apps/web/src/lib/csp.ts`](../../../apps/web/src/lib/csp.ts): every page gets a fresh nonce and `script-src 'self' 'nonce-<n>'` — no `'unsafe-inline'` for scripts (#60, finding 424), so injected `<script>` tags and `onerror=` handlers do not run. Middleware sets the policy on the forwarded request too; Next.js reads the nonce from there and stamps it on its inline hydration scripts. That only happens at request time, so the root layout exports `dynamic = 'force-dynamic'` and no page is prerendered — a prerendered page would ship its hydration scripts without a nonce and never hydrate. The middleware matcher covers every path except `/api`, `/health`, `/ready`, `/_next/static`, `/_next/image`, `/favicon.ico` and router prefetches. `style-src 'self' 'unsafe-inline'` stays because the app uses React inline `style={{...}}` attributes, which cannot carry a nonce. Every page gets the same policy, because App Router soft navigation (`next/link`) keeps the policy of the document that was loaded first, so a per-route policy would apply to the wrong pages (#1307). Besides the defaults it carries `form-action 'self'` (an injected `<form>` cannot post to a foreign origin; frames need no directive because `frame-src` falls back to `default-src 'self'`), `img-src 'self' data: https://avatars.steamstatic.com https://avatars.akamai.steamstatic.com` (Steam avatars from `avatar_url`, and Monaco's `data:` editor decorations; #1306), `font-src 'self' data:` (Monaco inlines its codicon icon font as a `data:` URI) and `worker-src 'self' blob:` (Monaco starts its language workers from blob URLs).

The Monaco bundle itself is **not** loaded from a CDN. [`apps/web/scripts/sync-monaco.mjs`](../../../apps/web/scripts/sync-monaco.mjs) copies the pinned `monaco-editor` dependency's AMD build into `apps/web/public/monaco/vs` before `next dev` and `next build`, and the page points `@monaco-editor/loader` at `/monaco/vs`. It used to fetch from `https://cdn.jsdelivr.net`, which made the editor unusable for any operator whose network cannot reach that CDN: the page rendered normally but the editor pane hung on `Loading...` forever, because the AMD loader never resolved and `@monaco-editor/react` surfaces no timeout. The copy is pruned to what the `.cfg` editors use (they only open the `ini` language): the css/html/json/typescript language workers (`assets/*.worker-*` except the core `editor.worker`, and the `language/*/*.worker.js` AMD twins), `nls/lang` (translations, fetched only when `require.config` sets `availableLanguages`) and every basic-language grammar chunk except `ini` are removed, which takes the bundle from about 25 MB to about 5 MB. Opening another language in Monaco therefore needs its rules added to `KEPT_LANGUAGES` in the script (and `PRUNE_VERSION` bumped so existing copies are rebuilt). `public/monaco/` is generated, git-ignored, and listed as a `build` output in `turbo.json` so the Turbo cache restores it.

The unhashed files in `public/` (`/kits/*`, `/monaco/*`, `/theme-init.js`) get their own `Cache-Control` from `staticAssetCacheHeaders` in `next.config.mjs`: a day plus a stale-while-revalidate week for kit icons and Monaco, an hour for `theme-init.js` (it must follow the snapshot format `ThemeCustomizer` writes). `src/proxy.ts` leaves these paths out of its matcher, so no nonce policy is built for a static file.

Both policies differ on exactly one more directive: outside production, `script-src` also carries `'unsafe-eval'`. `next dev` compiles client chunks with an eval-based devtool, so without it the browser blocks the Next.js runtime itself — chunks download with 200s, nothing executes, and every page sits on its unhydrated server fallback emitting only a `securitypolicyviolation` event. `next build` emits no `eval`, so production does without. [`apps/web/src/lib/csp.test.ts`](../../../apps/web/src/lib/csp.test.ts) pins both policies, [`apps/web/src/proxy.test.ts`](../../../apps/web/src/proxy.test.ts) the header wiring and matcher, and [`apps/web/test/headers.test.ts`](../../../apps/web/test/headers.test.ts) that `next.config.mjs` sets no second, static policy. The switch reads `NODE_ENV` per request; no other env var is involved.
