# Squad Admin Panel

Open-source, self-hosted web admin panel for Squad dedicated servers. Install with one command; manage servers, players, and audit trail from a browser.

## Two ways to run it

| You want to | Where | Go to |
|---|---|---|
| Run the whole panel, game-server management included | Linux: Ubuntu 22.04 / 24.04 LTS, Debian 12+ (the host bridge uses Linux-only APIs) | [Quick start — full stack](#quick-start--full-stack-linux) |
| Change code and run tests | macOS or Linux | [Development](#development) |

## Quick start — full stack (Linux)

**Prerequisites**: Docker Engine + Compose v2 ([docs.docker.com/engine/install](https://docs.docker.com/engine/install/)).

```bash
git clone https://github.com/seregatipich/squad-admin-panel.git
cd squad-admin-panel
sudo ./infrastructure/operations/bootstrap.sh
```

The script is idempotent — safe to re-run. What it does:

1. Installs the privileged Go host-bridge (systemd unit + socket + `panel` group).
2. Creates the `data/` tree for PostgreSQL, Redis, Caddy, depot, and per-server files.
3. Generates `.env` with fresh secrets (the Postgres, Redis and backup passwords, `APP_ENCRYPTION_KEY`, `SESSION_SECRET`). **Copy the printed `APP_ENCRYPTION_KEY` offline** — losing it means RCON passwords in the DB can no longer be decrypted.
4. Adds `127.0.0.1 <APP_DOMAIN>` to `/etc/hosts` for dev domains (`*.lan`, `*.localhost`, `*.test`, `*.local`).
5. Runs `docker compose build` and `docker compose up -d`, then waits for health checks.

Default domain is `squad-panel.lan`. For production, edit `.env` before starting:

```env
APP_DOMAIN=admin.example.com
TLS_ISSUER=acme
ACME_EMAIL=you@example.com
```

Open `https://<APP_DOMAIN>/` — the first Steam login claims the Owner role automatically. To install by hand instead of `bootstrap.sh`, follow [`docs/operations/setup.md`](docs/operations/setup.md).

## Rebuild from scratch

Wipes everything — database, Redis, Caddy certs, per-server data, and the ~12 GB SteamCMD depot cache. Only `.env` secrets, the host bridge and the local backups (`data/backup-repo`, the restic repository, and `data/backup-dump`) are preserved; the script asks a second question before it will delete the backups too.

```bash
sudo ./infrastructure/operations/rebuild.sh
```

## Architecture

```
                         ┌──────────┐
                         │  Caddy   │ :80/:443 reverse proxy + TLS
                         └────┬─────┘
                    ┌─────────┼─────────┐
                    │         │         │
               ┌────▼───┐ ┌──▼──┐ ┌────▼────┐
               │  API   │ │ Web │ │ Workers  │
               │Fastify │ │Next │ │  Node.js │
               └──┬──┬──┘ └─────┘ └────┬────┘
                  │  │                  │
           ┌──────┘  └──────┐           │
      ┌────▼────┐     ┌────▼────┐  ┌───▼────┐
      │Postgres │     │  Redis  │  │ Bridge │  Go daemon (root)
      │  18     │     │   8     │  │  Unix  │  RPC allowlist
      └─────────┘     └─────────┘  │ socket │
                                   └───┬────┘
                                       │
                              ┌────────▼────────┐
                              │  Host system    │
                              │ Docker, UFW,    │
                              │ SteamCMD, files │
                              └─────────────────┘
```

### Services (infrastructure/docker/compose.yml)

| Service | Role |
|---------|------|
| **caddy** | Reverse proxy, TLS termination (self-signed or ACME) |
| **api** | Fastify REST + WebSocket server, auth, RBAC, audit logging |
| **web** | Next.js 16 / React 19 dashboard |
| **migrator** | One-shot Drizzle migration runner |
| **worker-rcon** | RCON polling + A2S UDP queries |
| **worker-log-ingest** | Docker log tailing, Squad log parsing |
| **worker-metrics-sampler** | Host metrics collection (CPU, memory, disk) |
| **worker-diag-flush** | Diagnostic event batching to database |
| **worker-audit-archiver** | Stub: heartbeat only, nothing is archived yet (cold-archiving of audit rows older than 90 days is planned) |
| **worker-event-partition** | Monthly partition rotation |
| **worker-config-sync** | Config sync and drift detection |
| **worker-\*** (the rest) | The other 12 workers in `infrastructure/docker/compose.yml` (scheduler, discord, role-expirer, automation, ban-sync and more). Every worker under `apps/workers/src/` has a `worker-*` service in the file |
| **postgres** | PostgreSQL 18 |
| **redis** | Redis 8 (pub/sub, streams, cache) |

### Key features

- **Server lifecycle**: install, edit, soft-delete with backup, restore from archive
- **Live updates**: single WebSocket per client via Redis pub/sub; status changes within ~5s
- **Config editor**: Monaco-based `.cfg` editor with versioned history
- **RCON + A2S**: live player list, server info, tickrate, kick/ban
- **Monitoring**: CPU/memory time-series charts, lag spike detection, crash loop detection
- **Tag management**: tag servers with chips, filter by tags
- **License management**: license key storage with encryption
- **Game updates**: coordinated depot update with server stop/restart
- **Audit trail**: append-only audit log with SHA-256 chain integrity
- **RBAC**: Owner, Admin, Moderator, QueuePriority, Cameraman, Intern seeded roles plus custom roles; permissions derived from role access flags

## Repository layout

```
apps/
  api/              Fastify API (REST + WebSocket)
  web/              Next.js 16 App Router
  bridge/           Go privileged daemon (panel-host-bridge)
  workers/          @squad/workers: every worker, src/<worker>/ (rcon, log-ingest, metrics, ...)
packages/
  shared-types/     Zod schemas (event envelope, API models)
  shared-config/    Permission keys, constants, heartbeat
  db/               Drizzle schema + migrations
  bridge-client/    TypeScript client for the Go bridge
  diag/             Diagnostic event utilities
infrastructure/
  docker/           Dockerfiles, compose files, image entrypoints, RNSquadJS overlay
  caddy/            Caddyfile
  operations/       bootstrap.sh, rebuild.sh, restore.sh, uninstall.sh, deploy and host install scripts
scripts/            development, CI and repository tooling
docs/               Architecture, component docs, operations, development
```

## Development

**Requirements**: Node.js 26+, pnpm 9+, Docker with Compose v2. the Go version in `apps/bridge/go.mod` only to build the bridge, which runs on Linux. macOS and Linux both work for everything below; no host bridge is needed.

```bash
pnpm install
cp .env.example .env             # fill POSTGRES_PASSWORD, REDIS_PASSWORD, REDIS_SIDECAR_PASSWORD,
                                 # RESTIC_PASSWORD, SESSION_SECRET, APP_ENCRYPTION_KEY
docker compose up -d postgres redis
eval "$(bash scripts/new-test-db.sh mydev)"   # migrated database + DATABASE_URL, TEST_DATABASE_URL, TEST_REDIS_URL
pnpm --filter @squad/api exec vitest run test/<file>.test.ts
pnpm dev:app                     # api on :3001 + web on http://localhost:3000, no build needed
```

How to fill `.env`, what `dev:app` reads, and how to run several checkouts side by side are in
[`docs/development/local-development.md`](docs/development/local-development.md).

```bash
pnpm build                       # all packages (not needed for dev:app or the api and web suites)
pnpm test:cov                    # the full JS suite with coverage
pnpm typecheck                   # TypeScript checks
pnpm lint                        # biome check
```

### Database

```bash
pnpm db:migrate                  # run pending migrations (needs DATABASE_URL)
pnpm db:studio                   # open Drizzle Studio GUI
```

```bash
pnpm db:generate <slug>          # SQL for the schema change in packages/db/src/schema
pnpm db:generate <slug> --custom # empty migration for hand-written DDL (triggers, partitions, data)
```

See [`docs/operations/migrations.md`](docs/operations/migrations.md).

### Bridge

```bash
pnpm bridge:build                # build Go binary
pnpm bridge:test                 # run Go tests
sg panel -c "bash infrastructure/operations/verify-bridge.sh"   # smoke test
```

## Operations

### Useful commands

```bash
docker compose ps                            # stack state
docker compose logs -f api                   # tail API logs
docker compose logs -f worker-rcon           # tail RCON worker
pnpm verify:audit-chain                      # validate audit log integrity
```

### Uninstall

```bash
sudo ./infrastructure/operations/uninstall.sh                  # interactive; confirms every destructive step
```

`uninstall.sh` asks separately before removing the host bridge and systemd units, the
`/var/lib/squad-panel` symlink, the `squad-depot` volume (the SteamCMD cache, ~12 GB),
the `data/` tree and the `panel` group. Removing `data/` first stops the stack with
`docker compose --profile backup down -v --remove-orphans`; the restic repository
(`data/backup-repo/`) and dump staging (`data/backup-dump/`) are kept unless you
confirm their deletion in an extra step.

### Environment variables

See [`.env.example`](.env.example) for all variables. Key ones:

| Variable | Required | Description |
|----------|----------|-------------|
| `APP_DOMAIN` | yes | FQDN for the panel |
| `POSTGRES_PASSWORD` | yes | PostgreSQL password (auto-generated) |
| `REDIS_PASSWORD`, `REDIS_SIDECAR_PASSWORD`, `RESTIC_PASSWORD` | yes | Redis, the Redis sidecar login and the backup repository (auto-generated; Compose refuses to start while they are blank) |
| `APP_ENCRYPTION_KEY` | yes | 32-byte key for RCON password encryption |
| `SESSION_SECRET` | yes | 32-byte key for session signing |
| `TLS_ISSUER` | no | `internal` (default) or `acme` for Let's Encrypt |
| `STEAM_API_KEY` | no | Steam Web API key for player lookups |

## Docs

Start at [`docs/README.md`](docs/README.md) for the full index:

- [`docs/architecture/`](docs/architecture/) — map, data flow, RBAC, security, decisions
- [`docs/components/`](docs/components/) — per-component docs (API, web, bridge, workers, DB)
- [`docs/operations/`](docs/operations/) — setup, env vars, deployment, troubleshooting
- [`docs/development/`](docs/development/) — local dev, testing, conventions

## License

MIT — see [LICENSE](LICENSE).

## History

Squad Admin Panel is created and maintained by Sergei Poluektov. Until 2026-09-16 it was
developed at `github.com/breaking-squad/squad-admin-panel`; it then moved here, to
`seregatipich/squad-admin-panel`, with its complete commit history and branches. The
copyright notice of that earlier home is kept in [LICENSE](LICENSE), as the MIT terms
require. Every contributor is recorded in `git log`.
