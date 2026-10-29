# Local development

| Path | Where | What you get |
|---|---|---|
| [Develop and run tests](#develop-and-run-tests-macos-or-linux) | macOS or Linux | Postgres and Redis in Docker; api, web dev server and test suites on the host. No host bridge, no game servers. |
| [Full stack](#full-stack-linux-only) | Linux (Ubuntu 22.04 / 24.04, Debian 12) | Every service in Docker behind Caddy, plus the host bridge that starts Squad servers. |

## Prerequisites

- Node 26 and pnpm 9.15 (pinned by `packageManager`; Node 25+ no longer bundles corepack, so `npm install --global corepack && corepack enable`). The Node range is enforced: `.npmrc` `engine-strict=true`, `.nvmrc`, and the pre-push checklist refuses an older Node. A suite on the wrong Node proves nothing (`localStorage` is `undefined` under happy-dom on Node 25+), and worker contract tests spawn the built `dist`, so rebuild (`pnpm turbo run build --filter=<worker>...`) after pulling.
- Docker with Compose v2. Full stack only: Linux and `sudo`. The Go version in `apps/bridge/go.mod` only to work on `apps/bridge` (Linux-only syscalls).

## Develop and run tests (macOS or Linux)

```bash
pnpm install
cp .env.example .env              # fill the six secrets below
docker compose up -d postgres redis
eval "$(bash scripts/new-test-db.sh mydev)"
pnpm --filter @squad/api exec vitest run test/<file>.test.ts
pnpm dev:app
```

1. **Fill `.env`.** `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `REDIS_SIDECAR_PASSWORD`, `RESTIC_PASSWORD`: `openssl rand -hex 32` each (URL-safe, they are embedded in URLs). `SESSION_SECRET`, `APP_ENCRYPTION_KEY`: `openssl rand -base64 32`. Compose refuses to start any service, `postgres` included, while one is blank. Everything else keeps its default for this path.
2. **Start Postgres and Redis.** `COMPOSE_FILE=infrastructure/docker/compose.yml` in `.env` lets plain `docker compose` find the stack. They publish `127.0.0.1:5432` and `127.0.0.1:6379`.
3. **Create a migrated test database.** [`scripts/new-test-db.sh`](../../scripts/new-test-db.sh) creates `test_<slug>`, applies migrations and prints three exports for `eval`: `DATABASE_URL` and `TEST_DATABASE_URL` (the same database; the api harness reads the second, workers and `pnpm db:migrate` the first, so they must not differ) and `TEST_REDIS_URL` (Redis password from `.env`, logical database 8-15 from the slug; the api harness throws when unset because it flushes databases). They live in that shell only. The same slug reuses the database; `--drop <slug>` removes it.
4. **Run tests.** Prefer one file or package over `pnpm test:cov`; `pnpm --filter @squad/api exec vitest run test/test-isolation.regression.test.ts` runs the isolation guard that single-file runs skip. Tiers and Redis databases: [testing.md](testing.md).
5. **Run the app.** `pnpm dev:app` (alias `pnpm dev`) starts the api (`127.0.0.1:3001`) and the web dev server (<http://localhost:3000>, proxies `/api` and `/health`) with hot reload and no prior build. Environment layers, lowest to highest precedence: `.env`; host-reachable defaults from [`scripts/dev-app.mjs`](../../scripts/dev-app.mjs) (`DATABASE_URL`/`REDIS_URL` at `127.0.0.1` with `POSTGRES_HOST_PORT`/`REDIS_HOST_PORT`, `API_PORT=3001`, `WEB_PORT=3000`, `API_URL`, `PANEL_PUBLIC_URL`; the `.env` values of `DATABASE_URL` and `PANEL_PUBLIC_URL` are compose-internal and ignored); optional gitignored `.env.local` (`${NAME}` references expand; see the block at the end of [`.env.example`](../../.env.example)); variables already exported in the shell, which is why the database from step 3 is the one the api uses (otherwise it uses the empty `admin` database). `node scripts/dev-app.mjs --print` shows the result with passwords masked and starts nothing.

> **On a host that runs the host bridge** (the stand host, any production host), never point an api or a worker you start by hand at the real socket unless its database is that host's panel database. The orphan sweep treats every server directory and container whose UUID is not in *its* database as an orphan; on 2026-10-19 an api started like this against a throwaway database wiped the stand's server configs and its container (#209). Leave `BRIDGE_SOCKET` / `PANEL_BRIDGE_SOCKET` unset: outside `NODE_ENV=production` they resolve to a path that never connects, and the api logs `host bridge disabled`. The sweep also refuses to delete anything when its database knows no servers or most of the host's servers look orphaned, but that floor is the last line of defence, not the first.

Hot reload covers the api (`tsx watch --conditions=development`), the web and the workspace packages they import. Not covered: the bridge, RCON, log ingestion and game servers (no host bridge on macOS, and `dev:app` starts no workers); workers (`pnpm --filter @squad/worker-<name> dev` resolves `@squad/*` from `dist/`, so run `pnpm build` once, and loads no `.env`); Steam login (OpenID needs a public HTTPS return URL; use `pnpm --silent mint:owner-session`). Under a name other than `PANEL_PUBLIC_URL` (for example `http://127.0.0.1:3000`), cookie-authenticated writes through the web rewrite still pass the cross-site guard, because the api compares `Origin` with `req.host`, which takes `X-Forwarded-Host` from loopback and private peers (`TRUST_PROXY`). `pnpm dev:all` is the old `turbo run dev --parallel` (about 23 watchers, api and web both on port 3000, no `.env`).

### Several worktrees on one machine

- **Postgres:** each caller gets its own database (`test_<slug>`; the pre-push checklist keeps `test_prepush_<worktree directory>`), so worktrees can share a container. When more than one postgres container runs, `new-test-db.sh` stops and lists them; pick with `PG_CONTAINER=<name>` or `COMPOSE_PROJECT_NAME`; `PG_HOST`, `PG_PORT`, `REDIS_HOST`, `REDIS_PORT` override the host side. The checklist hides the script's stderr, so export `PG_CONTAINER` in your shell profile.
- **Redis:** the api harness uses the database in `TEST_REDIS_URL` as the base of its worker slots (slot `n` on `8 + ((base - 8) + n) % 8`), so a checkout holds `VITEST_MAX_FORKS` (default 4) databases from its base. Bases at least `VITEST_MAX_FORKS` apart (modulo 8, e.g. `/8` and `/12`) do not flush each other; the slug hash does not guarantee that, so choose yourself or use separate Redis stacks.
- **Own stack per worktree:** set in that worktree's `.env` (Compose reads `.env`, not `.env.local`):

  | Variable | Default | Moves |
  |---|---|---|
  | `COMPOSE_PROJECT_NAME` | `squad-admin-panel` | containers, network, named volumes |
  | `POSTGRES_HOST_PORT` | `5432` | published Postgres port (`127.0.0.1`) |
  | `REDIS_HOST_PORT` | `6379` | published Redis port (`127.0.0.1`) |
  | `CADDY_HTTP_PORT`, `CADDY_HTTPS_PORT` | `80`, `443` | Caddy, full stack |

  `new-test-db.sh` and `dev:app` read the database ports from the same file; the host-network `worker-rcon` and sidecars follow them. `COMPOSE_PROJECT_NAME` outranks the literal `name:` in `infrastructure/docker/compose.yml` (kept literal because Compose 2.15 mangles an interpolated one and would rename every volume). `infrastructure/docker/compose.stand.yml` does not read these variables, and `infrastructure/operations/bootstrap.sh` still probes containers named `squad-admin-panel-*`.
- **Cleanup:** `bash scripts/prune-test-dbs.sh` lists `test_prepush_*` databases whose worktree is gone, `--older-than <days>` adds old `test_*` databases, `--yes` drops what was listed. It skips databases with open connections and only reads this clone's worktrees, so another clone's databases look orphaned: keep the dry run.

## Full stack (Linux only)

```bash
sudo ./infrastructure/operations/bootstrap.sh
```

Idempotent: installs the host bridge (`install-host-bridge.sh`), creates `data/`, writes `.env` with fresh secrets, maps a dev domain in `/etc/hosts`, builds the images and starts the stack; then browse to `https://<APP_DOMAIN>/`. The manual equivalent is in [setup.md](../operations/setup.md).

## Useful commands

| Command | Purpose |
|---|---|
| `pnpm --filter @squad/api dev` / `@squad/web dev` | One app only (api reads the environment, not `.env`; web on `$PORT`, default 3000). |
| `pnpm turbo run test` / `typecheck` | All workspaces; typecheck also runs `go build` on the bridge. |
| `pnpm exec biome check .` | Lint and format (`--write` fixes). |
| `pnpm verify:audit-chain` | Out-of-band hash-chain validation. |
| `pnpm weapon-icon-coverage [--csv <file>] [--top <n>]` | Share of combat-log weapon classes that resolve to an icon (M1) or show a family glyph (M6) and the most frequent ones that do not (needs `DATABASE_URL`, or a CSV snapshot). See [game-assets.md](../components/web/game-assets.md#coverage-report). |
| `pnpm db:generate <slug> [--custom]` / `pnpm db:migrate` / `pnpm db:studio` | Migrations (generation needs no database; migrate needs `DATABASE_URL`). See [migrations.md](../operations/migrations.md) for what Drizzle cannot express. |
| `pnpm --silent mint:owner-session -- --steam-id64 <id> --confirm-steam-id64 <id> --name <name>` | Promote a player to Owner and print a six-hour session token (needs `DATABASE_URL`; stdout is a secret). |

## Git hooks

`pnpm install` installs the [lefthook](../../.config/lefthook.yml) hooks; bypass with `--no-verify` only in an emergency.

**pre-commit** (parallel, on staged files): `branch-guard` (`scripts/git-guard.sh check-commit`: no direct commits on `master`, `dev` outside a merge, or `main`; see [agent-harness.md](agent-harness.md)); `biome-check` on staged `*.{ts,tsx,js,jsx,json,css}` (the drizzle-kit snapshots under `packages/db/drizzle` excluded); `go-fmt` on staged `apps/bridge/**/*.go` (`gofmt -l -s`, fix with `gofmt -w -s apps/bridge`, then `go vet ./...` for `GOOS=linux GOARCH=amd64`; skipped without `go`); `gitleaks protect --staged` (skipped when not installed). Each hook body is a single-line `bash scripts/hooks/<name>.sh`: lefthook 2.x hands a multi-line `run:` to `sh -c` as one argument and a `{staged_files}` expansion can exceed the command-line limit, and both fail on Windows (#151); `scripts/pre-push-checklist.test.ts` pins that shape.

**pre-push**: `branch-guard` checks the refspecs, then [`scripts/pre-push-checklist.sh`](../../scripts/pre-push-checklist.sh) runs only for a push that updates `dev` (a manual run or `FULL=1` always runs). A `dev` push deploys the stand without tests, so this is the last check before it; the full suite runs in `ci` on `master`. It checks only what the branch changed since the merge base with `origin/dev` (uncommitted and untracked files included):

1. `git fetch origin dev` (offline: the local ref is used).
2. `biome check apps packages scripts infrastructure/docker/rnsquadjs`.
3. gitleaks over `origin/dev..HEAD` (the push fails when it is not installed).
4. `turbo run typecheck` and `turbo run lint:types` for changed packages and their dependents; `pnpm typecheck:scripts` when `scripts/**/*.ts` or `scripts/tsconfig.json` changed.
5. `turbo run test` for the changed packages only; in `apps/api` the touched test files run and the service-free half runs in full for any change under `apps/api`.
6. `pnpm test:scripts` when `scripts/`, `infrastructure/` or `.github/` changed; for any other change only the database-free guards `env-docs`, `images` and `toolchain` (about 18 s).

Before step 1 the checklist puts the Node that `engines.node` declares first on `PATH` and takes a per-host lock (`/tmp/squad-prepush.lock`), so only one checklist runs at a time. Pushing over SSH needs a keepalive, because git holds the connection open while the checklist runs and GitHub drops it after about 6 idle minutes (`git push` then exits 141 after a green checklist): `git config core.sshCommand "ssh -o ServerAliveInterval=30 -o ServerAliveCountMax=10"`; `git-guard doctor` warns without it.

Suites that need Postgres or Redis (`@squad/api`, `@squad/db`, most workers, `test:scripts`) run against, in order: an exported `DATABASE_URL`; otherwise, with `.env` and the local stack running, `test_prepush_<worktree directory>` created and migrated by `new-test-db.sh` and kept between pushes; otherwise a throwaway database on a native Postgres at `127.0.0.1:5432` accepting the `.env` password; without a `.env`, a capped throwaway `pg-prepush-<worktree>` / `rd-prepush-<worktree>` container pair. With none, the push is blocked. `FULL=1 bash scripts/pre-push-checklist.sh` runs the full gate (full typecheck, `biome check .`, production build unless `SKIP_BUILD=1`, gitleaks, `test:scripts`, `test:cov`, mutation suite) and fails without a database. `PREPUSH_TURBO_CONCURRENCY` (default 2) limits parallel package tests, `VITEST_MAX_FORKS` Vitest workers. Turbo shares one cache between all worktrees of a clone (`TURBO_CACHE_DIR` overrides); `@squad/web` tests never wait for `next build` (the root `test` task in [`turbo.json`](../../turbo.json) depends on `^build` only).

## pnpm overrides and install scripts

Root `package.json` `pnpm.overrides` pins transitive versions workspace-wide. Every override is a `^` range, never an exact version (`scripts/toolchain.test.ts` fails on an exact one). Notable entries:

- `"@fastify/swagger-ui>@fastify/static": "^10.1.2"`: path-traversal fixes (GHSA-83w8-p2f5-377r, GHSA-8pvw-jcv7-9cmj); drop once `apps/api` moves `@fastify/swagger-ui` to `^6.1.1`.
- `"dompurify": "^3.4.13"`: satisfies lockfile scanners only; `monaco-editor` vendors its own DOMPurify (3.4.8 in Monaco 0.56.0), which only moves when Monaco is bumped.
- `"fast-uri": "^3.1.6"`: patched parser through every Fastify/AJV subtree.
- `"postcss": "^8.5.26"` also raises its internal `nanoid` edge.

Only the packages in root `pnpm.onlyBuiltDependencies` (`@biomejs/biome`, `@node-rs/argon2`, `esbuild`) may run install scripts; it must stay in `package.json` because pnpm 9 ignores the setting in `pnpm-workspace.yaml`. `ssh2` (its optional native crypto binding is not needed) and `lefthook` (the root `prepare` script installs hooks) are deliberately excluded. Add a package only when it cannot work without its script, and say why here.

Root `pnpm.patchedDependencies` holds one patch, `patches/postgres@3.4.9.patch`: the unreleased upstream fix [porsager/postgres#1265](https://github.com/porsager/postgres/pull/1265) for [porsager/postgres#1192](https://github.com/porsager/postgres/issues/1192), applied to the `src`, `cjs/src` and `cf/src` copies of `connection.js`. Without its first fix, a backend terminated right after a new connection's startup (`DROP DATABASE … WITH (FORCE)`, `pg_terminate_backend`, a server restart) rejects the driver's internal array-type query with nobody listening; the api exits on that unhandled rejection and Vitest fails a green run. `packages/db/test/postgres-startup-termination.test.ts` pins the behavior. The same patch hardens reserved connections (`sql.reserve()`, used by `withConfigWriteLock`) whose backend was terminated, in the `src`, `cjs/src` and `cf/src` copies of `index.js`: `reserve()` records the close in the connection's `onclose` hook, then rejects every later query of the handle with `CONNECTION_CLOSED` and makes its `release()` a no-op ([porsager/postgres#1199](https://github.com/porsager/postgres/issues/1199)). Without it the handle kept the connection that the pool had moved to `closed`: once the pool reconnected that slot for another client, the stale handle's queries ran on the other client's session and its `release()` handed that client's connection to the pool. `begin()` (used by `withConfigFileLock`, `withAdminsCfgServerLock` and every Drizzle transaction) had the same shape: its `onclose` hook only rejected the `begin()` promise while the scope ran on, so a scope whose backend died while it awaited other work sent its later statements and its final `commit` or `rollback` to the reconnected slot and ended another client's transaction. Its hook now marks the scope dead too, so those statements reject with `CONNECTION_CLOSED` and the scope never touches the connection again; `packages/db/test/postgres-begin-closed.test.ts` pins both endings. A waiting `reserve()` also survives a close: `onclose` used to shift it out of the pool queue into the reconnect, where nothing resolves a reserve, so it hung forever; it now stays queued (a new `Queue.peek()`, in the three `queue.js` copies) while it drives the reconnect, as `reserve()` itself does, and a failed reconnect rejects it and removes it from the queue, so no slot is handed to a settled promise. In `connection.js`, `execute()` rejects a query on a connection whose socket is gone or destroyed with `CONNECTION_CLOSED` instead of writing to it from a timer (an uncaught `TypeError` on the `null` socket, [#1208](https://github.com/porsager/postgres/issues/1208)). `reserve()` and `begin()` handles no longer reach it with a `null` socket, because `closed()` marks them dead in the same synchronous call that nulls the socket; it still covers the window on `ECONNRESET`, where the `error` event destroys the socket a phase before `close` marks the handle dead. And `closed()` clears the pending `ErrorResponse`, so the `57P01` of a query the termination interrupted no longer fails the first query of the slot's next connection. `packages/db/test/postgres-reserved-closed.test.ts` pins each of these except the `execute()` guard: its destroyed-socket window needs a connection reset (RST) the test cannot produce, and its `begin()` rollback case now ends at the dead flag before the guard. The patch is tied to that exact version: when `postgres` is bumped, drop it if the release contains the fix, otherwise regenerate it with `pnpm patch`. The Dockerfiles' `manifests` stage copies `patches/` next to the lockfile, since `pnpm install --frozen-lockfile` fails without it.

## Bridge development

```bash
cd apps/bridge
make build       # bin/panel-host-bridge (static)
make test        # go test -race -count=1 ./...
GOOS=linux GOARCH=amd64 go vet ./...   # a native vet fails on macOS
gofmt -l -s .    # must print nothing
govulncheck ./...
sudo install -m 0755 bin/panel-host-bridge /usr/local/bin/panel-host-bridge && sudo systemctl restart panel-host-bridge.service
```

Use `install`, not `cp`, over the running binary (`cp` fails with "Text file busy"). The e2e suite is described in [testing.md](testing.md#tier-3-end-to-end).
