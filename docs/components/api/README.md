# `api` — Fastify HTTP/WebSocket service

Fastify 5 + Zod type provider. REST under `/api/v1/*`, WebSockets for install streaming, live logs and the live event bus. Owns auth, RBAC, audit, install orchestration and status reconciliation. It does not talk RCON or parse Squad logs (workers do), render UI (`web`), or write the host filesystem (the bridge does).

## Responsibilities

- **Auth:** Steam OpenID 2.0 only (`src/lib/steam-openid.ts`, `node:crypto`, no auth library). Cookie sessions keyed on `players.steam_id64`, sliding TTL with throttled DB touch.
- **RBAC:** each authed route declares `config.permissions`; the global `onRequest` hook (`plugins/auth.ts`) answers 401/403. `config.roleFlags` (e.g. `['canManageClans']`) gates on role flags without a catalogue key (`403 { error: 'forbidden', required: ['can_manage_clans'] }`); `config.squadPermissions` gates on live-Squad permissions (`ban`, `kick`, `changemap`, `chat`).
- **HTTP caching:** [`plugins/cache-control.ts`](../../../apps/api/src/plugins/cache-control.ts) adds `Vary: Cookie, Authorization` everywhere and `Cache-Control: private, no-store` to any response that may be caller-specific (every non-public route, and a `config.public` route answering a request with a cookie/`Authorization` or setting a cookie). A route that sets its own `Cache-Control` keeps it (`GET /api/v1/public/banlist` sends `private, no-cache` so `ETag` revalidation works).
- **Audit:** every mutation declares `config.audit`; rows are hash-chained and append-only (DB triggers).
- **Install orchestration:** `POST /api/v1/servers/:id/install` drives `bridge.depot_update` → `seedConfigs` → `bridge.ufw_rule` → `bridge.container_run`.
- **Status reconciliation:** [`plugins/status-reconciler.ts`](../../../apps/api/src/plugins/status-reconciler.ts) polls Docker through `container_inspect_batch` (one fork per tick).
- **Worker liveness:** aggregates `worker:heartbeat:{name}` for `/api/v1/health/workers`.

## Code location

- Entrypoint [`src/index.ts`](../../../apps/api/src/index.ts) → [`server.ts`](../../../apps/api/src/server.ts), which registers plugins in a load-bearing order (registration order is hook order) and then routes.
- [`routes/`](../../../apps/api/src/routes/): each module is imported and registered in `routes/index.ts`, the single list the server and the test harness share. Paths are hardcoded full `/api/v1/...` strings. A route that outgrew one file (`clans.ts`, `servers.ts`, `server-configs.ts`, `role-members.ts`, `integrations-discord.ts`) stays one entry there and registers one sub-plugin per concern from the sibling directory; shared schemas, mappers and services live in `lib/<resource>/`.
- [`plugins/`](../../../apps/api/src/plugins/): audit, auth, bridge, bridge-heartbeat, cache-control, csrf, database, db-health, error-diag, events-feed, health, heartbeat-watch, install-progress, live-bus, metrics, orphan-sweep, rate-limit, redis, request-context, security-headers, session-prune, status-reconciler, websocket (`types.ts` holds the Fastify augmentation).
- [`lib/`](../../../apps/api/src/lib/): business logic, one module or `<resource>/` directory per concern.
- Fastify uses `fastify-type-provider-zod`, which serializes responses with Zod `encode`, so a response schema must be encodable.

## Depends on / used by

[`bridge`](../bridge/README.md) (every privileged action), [`db`](../db/README.md) (sole writer to the operational schema), Redis (sessions, rate-limit, event streams, blame cache, heartbeats), [`shared-types`](../shared-types/README.md), [`shared-config`](../shared-config/README.md), [`bridge-client`](../bridge-client/README.md). Used by [`web`](../web/README.md) and external integrations (Discord webhook, Prometheus scraper).

```bash
pnpm --filter @squad/api dev          # tsx watch src/index.ts
curl -k https://admin.localhost/health
```

## Testing

Tiers and general setup: [development/testing.md](../../development/testing.md) and [local-test-setup.md](../../development/local-test-setup.md). API specifics:

- Suites live in `apps/api/test/` (unit and DB-backed integration side by side), `test/property/` (fast-check, e.g. audit hash-chain integrity), `test/security/` (permission matrix, SQL-injection, XSS, cookie attributes, real-socket WS auth boundary) and `test/e2e/`.
- `buildIntegrationApp` (`test/integration/harness.ts`) clones a once-migrated template database per test (`CREATE DATABASE … TEMPLATE`); `global-setup.ts` embeds a random `runId` in every `sqtest_*`/`sqtmpl_*`/`sqworker_*` name and only sweeps its own, so several local sessions can share one Postgres. Files run in parallel forks (`VITEST_MAX_FORKS`, default 4, cap 8), each with its own database and Redis logical DB. `loginAsOwner(h)` creates a session directly and invalidates the RBAC cache. Without `TEST_DATABASE_URL` the harness resolves the password from `POSTGRES_PASSWORD`, `DATABASE_URL`, then `.env`, and throws instead of falling back to `admin`.
- The permission matrix (`test/security/permission-matrix.*`) sweeps every route that declares `config.permissions` via `inject()` in four disjoint parts; WebSocket routes (`/ws/live`, `…/logs/ws`, `…/install/ws`, `/depot/progress/ws`) cannot be injected and are covered by `ws-auth-boundary.test.ts` (real socket, expects 401).
- `audit-coverage.test.ts` fails on a mutating route without `config.audit`, and statically requires a `server.*` `diag.emit` in the handler source of every route that flips `servers.status`.
- Bridge-dependent tests use an inline fake bridge. E2E (`pnpm --filter @squad/api test:e2e`) runs by hand against a live panel and skips silently without `PANEL_TEST_COOKIE` (plus `PANEL_TEST_URL`); no workflow runs it.
- Gotchas: `audit_log.id` is a bigserial and must be stringified before `JSON.stringify`; `not_polled` is a real `rcon_state` value; the bridge-client decode-error path must not permanently close the client; `__Host-` cookies need `Secure`, so login does not work locally without HTTPS via Caddy; table-qualify `ORDER BY audit_log.id` (an unqualified `id` can resolve to a text select expression and sort lexicographically).

## See also

[API reference](api.md), [reading player data from an external tool](external-read-api.md), [configuration](configuration.md), [layer catalog](layers.md), [data model](data-model.md), [flows](flows.md), [troubleshooting](troubleshooting.md).
