# Architecture map

The panel is a **frontend**: a Next.js app that talks to one backend, [garnison-backend](https://github.com/deadline-squad/garnison-backend) (a separate project with its own repository, database and services). Everything that used to live here next to it — the API, the worker fleet, the Go host bridge, the Postgres schema and the container stack for Squad servers — is gone from this repository; the panel only knows the backend's HTTP/WebSocket contract.

```
 Browser ──► Caddy (:443, TLS) ──► web (Next.js standalone, :3000) ──► garnison-backend (API_URL)
                                     │  /api/* and /health are proxied by Next's rewrites,
                                     │  server-side rendering fetches API_URL directly
```

## Layout

| Path | What it is |
|---|---|
| `apps/web` | The Next.js app ([component docs](../components/web/README.md)): every page, the design system, the live-bus client. |
| `packages/api-client` | Typed HTTP client and WebSocket helpers for garnison-backend (`createApiClient`, `collectPages`, the `/ws` frame types). |
| `packages/shared-types` | Types and schemas the web app shares with the backend contract: server and player DTOs, live events, server-settings bounds ([docs](../components/shared-types/README.md)). |
| `packages/shared-config` | Constants and pure helpers that mirror backend rules: the permission registry, role colours, config-file classes, ban-length and banned-name rules, soldier and vehicle catalogues ([docs](../components/shared-config/README.md)). |
| `infrastructure/` | What serves the app on a host: the web and Caddy images, compose files, the Caddyfile, the stand deploy scripts and the CI runner installer. |
| `scripts/` | Repository tooling: the branch-model guards and pre-push checklist, deploy script tests, the quality ratchet, the game-asset extraction pipeline (`client-assets/`). |

## The backend contract

- **Where it lives.** garnison-backend owns the routes, the permission checks, the audit trail, the database and every game-server operation. This repository holds no copy of that logic, only the client side of the contract.
- **How the browser reaches it.** Never directly: the browser calls this app's origin, and `rewrites()` in [`next.config.mjs`](../../apps/web/next.config.mjs) forwards `/api/*` and `/health` to `API_URL`. Server components and route handlers fetch `API_URL` themselves through `src/lib/api.ts`.
- **Guard against drift.** `apps/web/src/lib/api-contract.test.ts` checks every route and query key the web app calls against the backend's published `api-contract.json`; a call the backend does not have fails the test.
- **Mock mode.** `NEXT_PUBLIC_API_MODE=mock` runs the app against a local MSW server (`apps/web/.local-mocks/`, never committed) so UI work needs no backend.

## Invariants

- No raw `fetch(` in the web app outside tests (`src/raw-fetch-ratchet.test.ts`): every request goes through `src/lib/api.ts`.
- Every user-visible string is Russian; code, comments and docs are English.
- The CSP is built per request with a nonce (`src/proxy.ts`), so no page may be prerendered; see [web configuration](../components/web/configuration.md#security-headers-and-csp).
- The root of `@squad/shared-config` is not browser-safe by contract; web code imports a subpath (`@squad/shared-config/permissions`), pinned by `src/shared-config-imports.test.ts`.
