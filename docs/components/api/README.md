# `api` — Fastify HTTP/WebSocket service

Fastify 5 + Zod type-provider. REST under `/api/v1/*`, WebSocket for install streaming and live logs. Owns auth, RBAC, audit, install orchestration, status reconciliation.

## Responsibilities

- Auth: Steam OpenID 2.0 (only login method). Cookie sessions keyed on `players.steam_id64`. Sliding TTL with throttled DB touch.
- RBAC: every authed route declares its permissions in `config.permissions`. The global `onRequest` hook (`plugins/auth.ts`) returns 401/403 accordingly. Routes gated on a role flag that has no catalogue key declare `config.roleFlags` (e.g. `['canManageClans']`), enforced by the same hook with `403 { error: 'forbidden', required: 'can_manage_clans' }`. Routes gated on a live-Squad permission (`ban`, `kick`, `changemap`, `chat`) declare `config.squadPermissions`, answered with `403 { error: 'forbidden', required: 'changemap' }`.
- HTTP caching: [`plugins/cache-control.ts`](../../../apps/api/src/plugins/cache-control.ts) adds `Vary: Cookie, Authorization` to every response and `Cache-Control: private, no-store` to every response that may be caller-specific (any non-public route, and a `config.public` route answering a request with a cookie or `Authorization` header, or setting a cookie). A route that sets its own `Cache-Control` keeps it — `GET /api/v1/public/banlist` sends `private, no-cache` so its `ETag` / `Last-Modified` revalidation still works while no shared cache may store it. Anonymous public responses (health probes, `/api/v1/public/stats`) are left as they were.
- Audit: every mutation route declares `config.audit`; audit rows are hash-chained and append-only (DB triggers reject `UPDATE`/`DELETE`).
- Install orchestration: WebSocket flow under `POST /api/v1/servers/:id/install` that drives `bridge.depot_update` → `seedConfigs` → `bridge.ufw_rule` → `bridge.container_run`.
- Status reconciliation: [`plugins/status-reconciler.ts`](../../../apps/api/src/plugins/status-reconciler.ts) polls Docker through `container_inspect_batch` (one fork per tick) every 4 s, settled `stopped`/`ready` servers every 30 s.
- Worker liveness: aggregates `worker:heartbeat:{name}` Redis keys for `/api/v1/health/workers`.

## What this component does NOT do

- It does not talk RCON or parse Squad logs — those are workers.
- It does not render UI — `web` does.
- It does not write to the host filesystem directly — the bridge does.

## Code location

- Entrypoint: [`apps/api/src/index.ts`](../../../apps/api/src/index.ts) → [`server.ts`](../../../apps/api/src/server.ts) registers routes and plugins.
- Routes: [`apps/api/src/routes/`](../../../apps/api/src/routes/) — 113 route modules, each imported and registered in [`routes/index.ts`](../../../apps/api/src/routes/index.ts), the single list the server and the test harness share (a new route file must be added there). Route paths are hardcoded as full `/api/v1/...` strings. A route file that outgrew one module (`clans.ts`, `servers.ts`, `server-configs.ts`, `issues.ts`, `role-members.ts`, `integrations-discord.ts`) stays the one entry registered in `routes/index.ts` and registers one sub-plugin per concern from the sibling directory of the same name (`routes/clans/`, …); shared schemas, mappers and service logic live in `apps/api/src/lib/<resource>/`.
- Plugins: [`apps/api/src/plugins/`](../../../apps/api/src/plugins/) — 23 plugin files plus `types.ts` (the Fastify type augmentation): `audit`, `auth`, `bridge`, `bridge-heartbeat`, `cache-control`, `csrf`, `database`, `db-health`, `error-diag`, `events-feed`, `health`, `heartbeat-watch`, `install-progress`, `live-bus`, `metrics`, `orphan-sweep`, `rate-limit`, `redis`, `request-context`, `security-headers`, `session-prune`, `status-reconciler`, `websocket`. [`server.ts`](../../../apps/api/src/server.ts) registers them in a load-bearing order (registration order is hook order), together with the third-party `cookie`, `multipart`, `swagger` and `swagger-ui` plugins and `lib/diag.ts`. `security-headers.ts` registers `@fastify/helmet` and adds `Permissions-Policy`. `rate-limit.ts` registers `@fastify/rate-limit` and the per-route limits.
- Libs: [`apps/api/src/lib/`](../../../apps/api/src/lib/) — business logic, one module (or `<resource>/` directory) per concern, for example `blame.ts` (Myers diff for config blame), `crypto.ts`, `sessions.ts`, `rbac.ts`, `steam-openid.ts`.

## Dependencies

- Fastify 5.12 + `fastify-type-provider-zod` 7 + Zod 4.6 (the provider serializes responses with Zod 4.2+ `encode`, so a response schema must be encodable)
- `@fastify/cookie/helmet/multipart/rate-limit/websocket/swagger(-ui)`
- Auth: Steam OpenID 2.0 implemented in `src/lib/steam-openid.ts` with `node:crypto` (no auth library)
- Logs/metrics: `pino` 10, `@prometheus-io/client` 0.16
- Redis: `ioredis` 6; HTTP egress: `undici` 8
- DB: `drizzle-orm` 0.45 via `@squad/db`

## Components that depend on it

- [`web`](../web/README.md) — every dashboard page polls or subscribes to API endpoints.
- External integrations (Discord webhook, future Prometheus scraper).

## Components it depends on

- [`bridge`](../bridge/README.md) — every privileged action.
- [`db`](../db/README.md) — sole writer to the operational schema.
- Redis — sessions, rate-limit, event streams, blame cache, worker heartbeats.
- [`shared-types`](../shared-types/README.md), [`shared-config`](../shared-config/README.md), [`bridge-client`](../bridge-client/README.md).

## Basic usage

```bash
pnpm --filter @squad/api dev          # tsx watch src/index.ts
curl -k https://admin.localhost/health
```

## See also

- [API reference](api.md)
- [Configuration](configuration.md) — env vars, ports, plugin tunables.
- [Flows](flows.md) — install WebSocket sequence, status reconciler loop.
- [Testing](testing.md) — three tiers (unit, integration, e2e).
