# Squad Admin Panel — documentation

Open-source, self-hosted control panel for Squad dedicated servers. Owns the full destructive lifecycle: install, update, start/stop, live config editing, log/event ingestion, audit, **soft-delete with mandatory config backup**, and **restore from archive**. Each Squad server runs as its own Docker container; the panel is `docker compose up -d` on a single Linux host. Live status (server, container, RCON, bridge connectivity) is pushed over a single authenticated WebSocket so the UI never feels stale.

## Table of contents

### Architecture

- [**Architecture map**](architecture/map.md) — layout, privilege zones, privilege boundary, API, workers, messaging, database
- [Data flow](architecture/data-flow.md) — install, external-server, delete/restore flows, event pipeline, live bus
- [RBAC](architecture/rbac.md) — permission keys, system roles, enforcement
- [Security](architecture/security.md) — threat model, secrets, attack surface, dependency scans, SBOM ([reporting policy](../.github/SECURITY.md))
- [Decisions](architecture/decisions.md) — standing architectural choices and why

### Components

- [`api`](components/api/README.md) — Fastify HTTP/WebSocket (every route: [route reference](components/api/route-reference.md), generated)
- [`api-tokens`](components/api-tokens/README.md) — Bearer auth + per-user API tokens ([reading player data from an external tool](components/api/external-read-api.md))
- [`live-bus`](components/live-bus/README.md) — typed WebSocket push channel + Redis pub/sub fan-out
- [`web`](components/web/README.md) — Next.js dashboard ([design system](components/web/design-system.md), [game assets](components/web/game-assets.md), [client evidence tables](components/web/game-assets-client-evidence.md))
- [`bridge`](components/bridge/README.md) — Go host daemon (the only privileged component)
- [`rbac`](components/rbac/README.md) — permission registry, roles, enforcement
- [`workers`](components/workers/README.md) — the worker fleet, one directory per worker under `apps/workers/`
- [`db`](components/db/README.md) — Drizzle schema + Postgres migrations
- [`diag`](components/diag/README.md) — `@squad/diag` panel-internal diagnostic event emitter (Redis Stream `diag:queue`)
- [`shared-types`](components/shared-types/README.md) — Zod schemas + `EventEnvelope`
- [`shared-config`](components/shared-config/README.md) — permission keys, bridge-method allowlist
- [`bridge-client`](components/bridge-client/README.md) — TS client for the Go bridge
- [`chat-ingest`](components/chat-ingest/README.md) — `@squad/chat-ingest` shared chat ingestion pipeline used by `worker-log-ingest` and `worker-rcon`
- [`steam-api`](components/steam-api/README.md) — `@squad/steam-api` Steam Web API fetchers with Redis caching

### Operations

- [Setup](operations/setup.md) — first-time install on a host
- [Deployment](operations/deployment.md) — dev stand deploy, rollback, runner install, container topology, image rebuild, update procedure
- [Data retention](operations/data-retention.md) — what each store keeps, for how long, which windows are configurable, and what has no window
- [Dossier aggregate repair](operations/dossier-repair.md) — dry run, backup, safe and full repair of the per-player weapon/vehicle aggregates
- [Bans drift report](operations/bans-drift-report.md) — read-only dry run that lists ledger bans which disagree with a copy of a server's `Bans.cfg` ("unbanned on paper", active but unlisted)
- [Log-ingest data repair](operations/log-ingest-data-repair.md) — rehearsed, not-yet-run plan for ghost and open matches, self teamkills and bleed-out weapons written by older log-ingest releases
- [Environment variables](operations/environment-variables.md) — `.env` reference
- [Migrations](operations/migrations.md) — Drizzle migration workflow, forward-only policy, DB reset
- [Monitoring](operations/monitoring.md) — logs stream, metrics stream, worker liveness, audit chain
- [Config snapshots of external servers](operations/config-snapshot-push.md) — the game host of an external server pushes masked copies of its config files on a systemd timer; the panel shows them read-only. Install, verify, rollback
- [Remote lists](operations/remote-lists.md) — the panel serves the admin and ban lists to game servers by URL, so it writes neither `Admins.cfg` nor `Bans.cfg`; token management is the «Списки для серверов» settings page
- [Postgres tuning](operations/postgres-tuning.md) — memory/planner flags, the connection budget arithmetic, measurements
- [Postgres major upgrade](operations/postgres-major-upgrade.md) — dump-and-restore procedure for moving to a new major, data-directory layout
- [Troubleshooting](operations/troubleshooting.md) — common operator-level issues

### Development

- [Local development](development/local-development.md) — clone-to-running-stack
- [Local test setup](development/local-test-setup.md) — isolated, migrated test database; env vars; API test rules
- [Testing](development/testing.md) — unit / integration / e2e tiers
- [Conventions](development/conventions.md) — monorepo layout, language choices, commit style, invariants
- [Code style](development/code-style.md) — formatting, naming, imports, Biome config
- [CI pipeline and pre-check](development/ci.md) — the `ci` workflow, self-hosted runners and trust model, promotion, pins, the pre-push checklist
- [Completion evidence](development/completion-evidence.md) — issue evidence comments and the parallel-wave handoff
- [Writing issues](development/issue-writing.md) — the issue lifecycle: the four-point analysis every issue carries, its layout, the executor brief a smaller model can implement from, updating, closing, reverts and reopening
- [Why the issue rules are what they are](development/issue-rules-evidence.md) — the incident or published measurement behind each issue and executor-brief rule, and how to change a rule
- [Agent enforcement harness](development/agent-harness.md) — branch-model guards, rulesets, `verify-done.sh`
- [Solving issues in parallel](development/solve-issues-parallel.md) — `pnpm solve:issues` with Claude Managed Agents
- [Remediation programme](development/remediation/plan.md) — the 2026-10 architecture remediation plan, its findings catalogue and the state files (`tasks.json`, `scripts/remediation/state.ts`) the orchestrator runs it from

Design specs and plans do not live in `docs/`: they are removed once the work ships or is abandoned, and the repository history keeps them. The one exception while it runs is the architecture remediation programme in `development/remediation/`, which its last task removes in the same way.

## Maintenance rules

`docs/` is part of the source of truth. Every change to code, schema, configuration, or workflow must land with the matching documentation update in the same task. The policy is the "Documentation" rule in [CLAUDE.md](../.claude/CLAUDE.md#documentation); new docs are linked from the table of contents above.

When code and docs disagree, **the code wins** — but the doc must be updated to match in the same change. Never document behavior that does not exist.
