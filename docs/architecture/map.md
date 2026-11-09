# Architecture map

A short, verified overview of how `squad-admin-panel` is laid out and which contracts hold it together. It names where things live and links to the documents that go deep; it deliberately carries few numbers, because counts rot faster than structure.

| If you want | Read |
|---|---|
| Install / stop / delete / restore sequences | [data-flow.md](data-flow.md) |
| Permissions and roles | [rbac.md](rbac.md), [components/rbac](../components/rbac/README.md) |
| Threat model and secrets | [security.md](security.md) |
| Why a choice was made | [decisions.md](decisions.md) |
| One component in depth | `docs/components/<name>/` (see [Components](#components-and-where-their-docs-live)) |
| Operating the stack | [`docs/operations/`](../operations/) |

## The system in one paragraph

A self-hosted control plane for Squad game servers on **one Linux host**, shipped as one Docker Compose stack. Caddy terminates TLS and fronts `web` (Next.js) and `api` (Fastify). Background work runs in independent worker processes that talk to Postgres and Redis. The only privileged component is the Go **bridge**, a root systemd daemon that owns the Docker socket and is reached over a Unix socket; every game server is a container the bridge starts. Live updates reach browsers over one WebSocket fed by Redis pub/sub.

```
browser ─▶ Caddy ─┬─▶ web (Next.js 16)
                  └─▶ api (Fastify 5) ──▶ Postgres (Drizzle)
                          │  ▲               ▲
                          │  └── Redis ◀─────┤  Streams, pub/sub, heartbeats
                          ▼                  │
              workers (apps/workers) ────────┘
                          │
   unix socket /run/panel-host-bridge/bridge.sock
                          ▼
        bridge (Go, root, systemd) ──▶ docker ──▶ one squad-server container per game server
                                                  (+ one RNSquadJS sidecar per cut-over server)
```

## Repository layout

| Path | What it is |
|---|---|
| `apps/api` | Fastify 5 HTTP + WebSocket API: `src/server.ts`, `src/plugins/`, `src/routes/`, `src/lib/` |
| `apps/web` | Next.js 16 App Router dashboard, Russian-only UI; route groups `(dashboard)`, `(me)`, `(public)`, plus `login` and `setup` |
| `apps/workers` | One package (`@squad/workers`): one deployable per `src/<worker>/`, its tests in `test/<worker>/`; `test/_shared` holds the shared contract test |
| `apps/bridge` | Go host daemon (`cmd/panel-host-bridge`, `internal/{auth,fsx,handlers,metrics,rpc,runner,sysd,validate}`) |
| `packages/` | `db`, `shared-types`, `shared-config`, `diag`, `bridge-client`, `chat-ingest`, `steam-api` |
| `infrastructure/docker/` | Dockerfiles (`api`, `web`, `worker`, `restic`, ...), `compose.base.yml` (every service) extended by `compose.yml` (install) and `compose.stand.yml` (dev stand), `compose.local.yml` (local dev overlay), `rnsquadjs/` sidecar overlay; the `Caddyfile` of both is in `infrastructure/caddy/` ([deployment.md](../operations/deployment.md#compose-files)) |
| `infrastructure/caddy/` | The `Caddyfile`: `install` sites for an install, `stand` sites for the dev stand |
| `infrastructure/operations/` | Host scripts: install (`bootstrap.sh`, `install-host-bridge.sh`, `install-ci-runner.sh`), deploy (`deploy-release.sh`, `deploy-stand.sh`, `rollback-stand.sh`), `rebuild.sh`, `restore.sh`, `uninstall.sh`, `verify-bridge.sh`, `squad-config-push/` |
| `scripts/` | Development, CI and repository tooling (git guard, pre-push checklist, `verify-done.sh`, test databases) and the contract tests of every script, including those in `infrastructure/` |
| `docs/` | This documentation tree; table of contents in [docs/README.md](../README.md) |

## Privilege boundary

`apps/bridge` is the only privileged component. Everything else calls it through `packages/bridge-client`. The RPC set is a closed allowlist (`BRIDGE_METHODS`, listed in [shared-config/data-model.md](../components/bridge/api.md)) kept in lockstep across three files: `packages/shared-config/src/bridge-methods.ts`, `packages/bridge-client/src/client.ts` and `apps/bridge/internal/handlers/handlers.go`. Arguments (paths, images, mounts, config file names) are allowlisted in `apps/bridge/internal/validate/`; the bridge builds `docker run` from structured parameters and never accepts raw flags. Access control is the socket itself: socket activation plus a `SO_PEERCRED` primary-GID check, which is why bridge-consuming containers run as `user: "<uid>:${PANEL_GID}"` and cannot use `group_add`. Details: [components/bridge](../components/bridge/README.md), [components/bridge-client](../components/bridge-client/README.md).

## API (`apps/api`)

- `src/server.ts` registers plugins in a load-bearing order (registration order is hook order), then calls `registerRoutes()` from `src/routes/index.ts`. The test harness calls the same function, and `test/route-registration-parity.test.ts` fails when a route file is not registered.
- Authorization and auditing are data on the route, enforced by global hooks: `config.permissions` (keys from `packages/shared-config/src/permissions.ts`) and `config.audit` (required on every mutating route, enforced by `audit-coverage.test.ts`). Routes hardcode full `/api/v1/...` paths; business logic lives in `src/lib/`.
- Identity: Steam OpenID login (`lib/steam-openid.ts`) with a first-owner claim, Discord OAuth as a second provider (`lib/discord-oauth.ts`), cookie sessions (`lib/sessions.ts`) and per-user API tokens (`lib/api-tokens.ts`). A few routes are public and token-authenticated (`public-*.ts`, media upload tokens).
- Plugins with their own lifecycle include the status reconciler (flips `servers.status` from `container_inspect`), the audit writer, the live-bus fan-out, heartbeat watch and orphan sweep. Docs: [components/api](../components/api/README.md), [components/live-bus](../components/live-bus/README.md), [components/api-tokens](../components/api-tokens/README.md).

## Web (`apps/web`)

No server-state library: pages use `useState`/`useEffect`, inline `fetch('/api/v1/...', { credentials: 'include', cache: 'no-store' })` and per-page polling; live events arrive on `/api/v1/ws/live`. The browser-side event union in `src/lib/live-bus.ts` is separate from the API's (`apps/api/src/plugins/live-bus.ts`) and both must change together. Design system: [components/web](../components/web/README.md).

## Workers (`apps/workers`)

Independent deployables that share types, not code. Each `src/<worker>/index.ts` (in the one `@squad/workers` package) hand-rolls env, Postgres, Redis, `createDiag`, optionally the bridge, `startHeartbeat`, signal handling and a tick loop; copy-paste between workers is deliberate. All run from the one image built by `infrastructure/docker/worker.Dockerfile`; `WORKER=<name>` in each service's environment picks the worker at start-up. Health is Redis-only (`worker:heartbeat:<name>`, TTL 30 s) and no worker opens a port. The heartbeat and SIGTERM contract is tested by `apps/workers/test/_shared/contract.ts`. Directory list: `ls apps/workers/src`.

| Group | Workers |
|---|---|
| Game server I/O | `rcon` (RCON supervisor, rosters, A2S, squad history), `log-ingest` (log parser, retention), `config-sync` (writes managed `Admins.cfg` segments through the bridge) |
| Data lifecycle | `event-partition`, `audit-archiver`, `diag-flush` (`diag:queue` to `diagnostic_events`), `metrics-sampler` (backups run in the `restic` compose service, not in a worker) |
| Aggregation | `stats` (dossier reconcile guard, no compose service), `leaderboard-aggregator`, `presence-daily` |
| Access and moderation | `role-expirer`, `clan-priority-expirer`, `ban-sync` |
| Integration | `discord`, `steam-refresh`, `automation` (event-driven trigger rules) |
| Scheduling | `scheduler` (scheduled tasks, season finalize ticks) |

Docs: [components/workers](../components/workers/README.md).

## Messaging

Redis Streams carry domain events in the `EventEnvelope` from `packages/shared-types` (`events:server:{id}`, `events:global`). Consumers are idempotent through a per-group Redis `dedup:<group>:<event_id>` key (checked before the side effect, set after it) and `XACK` only after the side effect commits; consumer groups are named `<service>:v<n>`. Browser updates go through one WebSocket fed by Redis pub/sub. The RNSquadJS sidecar (`infrastructure/docker/rnsquadjs/plugins/panelBridge`) is a second, per-server log pipeline running beside `log-ingest`; its design is in [decisions.md](decisions.md). Flow detail: [data-flow.md](data-flow.md).

## Database (`packages/db`)

Drizzle schema in `src/schema/`, forward-only SQL migrations in `drizzle/` (the `migrator` compose service applies them). Drizzle cannot express triggers, partitions or guards, so hand-written DDL (idempotent snippets in `sql/`) is appended to the generated migration. `audit_log` is an append-only SHA-256 hash chain and `config_versions` is append-only, both enforced by triggers; `events` and `diagnostic_events` are range-partitioned and rotated by `event-partition`. Migrations must stay compatible with the previous release because rollbacks never undo them. Docs: [components/db](../components/db/README.md), [operations/migrations.md](../operations/migrations.md).

## Configuration source of truth

Squad's own `.cfg` files on the host remain the source of truth for live server configuration. The panel seeds them from the depot at install time, writes them through the bridge and records every write in `config_versions`.

## Components and where their docs live

| Area | Docs |
|---|---|
| API, tokens, live bus, RBAC | [api](../components/api/README.md), [api-tokens](../components/api-tokens/README.md), [live-bus](../components/live-bus/README.md), [rbac](../components/rbac/README.md) |
| Web | [web](../components/web/README.md) |
| Bridge and its client | [bridge](../components/bridge/README.md), [bridge-client](../components/bridge-client/README.md) |
| Workers | [workers](../components/workers/README.md) (one directory per documented worker) |
| Shared packages | [db](../components/db/README.md), [diag](../components/diag/README.md), [shared-types](../components/shared-types/README.md), [shared-config](../components/shared-config/README.md) |

## Delivery

Pushes to `dev` deploy the development stand; `master` is fast-forwarded from `dev` and runs the full `ci` workflow. Procedures: [ci.md](../development/ci.md) (pipeline, runners, promotion), [deployment.md](../operations/deployment.md#dev-stand) (stand deploy, rollback). Local setup and tests: [local-development.md](../development/local-development.md), [testing.md](../development/testing.md).
