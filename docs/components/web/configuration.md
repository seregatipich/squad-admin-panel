# `web` — configuration

| Name | Required | Default | Environment | Description | Sensitive |
|---|---:|---|---|---|---|
| `API_URL` | yes | none (compose requires it) | server | Base URL of garnison-backend: server-side fetches in `src/lib/api.ts` and the `/api/*` and `/health` rewrites below. | no |
| `NODE_ENV` | no | `production` (in image) | server | Production mode of the standalone server; also switches the CSP (below). | no |

- **Tailwind 4:** `@tailwindcss/postcss` via [`postcss.config.mjs`](../../../apps/web/postcss.config.mjs); no `tailwind.config`, tokens are the `@theme` block in [`globals.css`](../../../apps/web/src/styles/globals.css).
- **Port:** `node server.js` (Next `output: 'standalone'`, `HOSTNAME=0.0.0.0`, port 3000). Caddy proxies every path, WebSocket upgrades included, to it over the compose network.
- **API rewrites:** `rewrites()` in [`next.config.mjs`](../../../apps/web/next.config.mjs) forwards `/api/*` and `/health` (to `${API_URL}/api/v1/health`) to `API_URL`. They carry all browser traffic to the backend, in `pnpm dev:app` and behind Caddy alike, since the panel has no api container of its own. `next build` freezes the `API_URL` it saw into `routes-manifest.json`; changing `API_URL` at container start affects only the server-side fetches in `src/lib/api.ts`, not these rules, so a stand build must see the right `API_URL`.
- **Live bus:** the browser socket URL is derived from `window.location`; no env var. Caddy forwards the upgrade to web, whose rewrite hands it to the backend.

## Security headers and CSP

`headers()` in `next.config.mjs` sets on every route `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Strict-Transport-Security: max-age=31536000` (no `includeSubDomains`/`preload`: the operator decides for the whole domain), `Referrer-Policy: no-referrer` (delegated upload links carry their token in the path; the API's CSRF guard reads `Origin`/`Sec-Fetch-Site`, not `Referer`), a `Permissions-Policy` denying camera, microphone, geolocation, payment and USB, and `Cross-Origin-Opener-Policy: same-origin`; `poweredByHeader: false`.

`Content-Security-Policy` is built per request by [`src/proxy.ts`](../../../apps/web/src/proxy.ts) with [`src/lib/csp.ts`](../../../apps/web/src/lib/csp.ts): a fresh nonce per page and `script-src 'self' 'nonce-<n>'`, no `'unsafe-inline'` for scripts. The policy is set on the forwarded request too, where Next.js reads the nonce for its inline hydration scripts. That works only at request time, so the root layout exports `dynamic = 'force-dynamic'` and no page may be prerendered (it would ship un-nonced scripts and never hydrate). The matcher covers every path except `/api`, `/health`, `/ready`, `/_next/static`, `/_next/image`, `/favicon.ico`, router prefetches and the unhashed `public/` files. Every page gets the same policy, because App Router soft navigation keeps the policy of the first loaded document. Notable directives:

- `style-src 'self' 'unsafe-inline'` (React inline `style` attributes cannot carry a nonce); `form-action 'self'`.
- `img-src 'self' data: https://avatars.steamstatic.com https://avatars.akamai.steamstatic.com` (Steam avatars, Monaco `data:` decorations); `font-src 'self' data:` (Monaco's inlined codicon font); `worker-src 'self' blob:` (Monaco language workers).
- Outside production `script-src` also has `'unsafe-eval'`: `next dev` compiles chunks with an eval-based devtool and the runtime would otherwise not execute (only a `securitypolicyviolation` event). The switch reads `NODE_ENV` per request.

Pinned by `src/lib/csp.test.ts`, `src/proxy.test.ts` (header wiring, matcher) and `test/headers.test.ts` (no second static policy in `next.config.mjs`).

## Monaco

The editor is served same-origin, never from a CDN. [`scripts/sync-monaco.mjs`](../../../apps/web/scripts/sync-monaco.mjs) copies the pinned `monaco-editor` AMD build into `apps/web/public/monaco/vs` before `next dev` and `next build`, and the page points `@monaco-editor/loader` at `/monaco/vs` (a CDN fetch left the pane on `Loading...` forever for networks that could not reach it). The copy is pruned to what the `.cfg` editors use (the `ini` language): non-core language workers, `nls/lang` and every basic-language grammar except `ini` are removed (about 25 MB down to 5 MB). Opening another language needs it added to `KEPT_LANGUAGES` in the script and `PRUNE_VERSION` bumped so existing copies are rebuilt. `public/monaco/` is generated, git-ignored, and a `build` output in `turbo.json`.

## Static files in public

Unhashed `public/` files (`/kits/*`, `/maps/*`, `/weapons/*`, `/vehicles/*`, `/audio/*`, `/monaco/*`) get their own `Cache-Control` from `staticAssetCacheHeaders` in `next.config.mjs`: a day plus a stale-while-revalidate week. The same folders are excluded from the `matcher` in `src/proxy.ts`, because a file needs no document policy and is no session-gated page; `test/headers.test.ts` and `test/proxy.test.ts` pin both lists, so a new folder has to be added to all three places. The game images are described in [game-assets.md](game-assets.md); `public/audio` has no file yet and is covered ahead of the first one.
