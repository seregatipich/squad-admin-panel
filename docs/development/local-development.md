# Local development

The panel is a frontend, so a development machine needs no database, queue or game server: only Node and a backend to talk to (a [garnison-backend](https://github.com/deadline-squad/garnison-backend) instance you can reach, or the local mocks).

## Prerequisites

- Node 26 and pnpm 9.15 (pinned by `packageManager`; Node 25+ no longer bundles corepack, so `npm install --global corepack && corepack enable`). The Node range is enforced: `.npmrc` `engine-strict=true`, `.nvmrc`, and the pre-push checklist refuse another major. Never npm or yarn.
- Docker with Compose v2 only to try the container stack ([deployment.md](../operations/deployment.md)).

## Run the app

```bash
pnpm install
echo 'API_URL=https://<your garnison-backend>' > .env.local
pnpm dev
```

`pnpm dev` (alias `pnpm dev:app`) runs [`scripts/dev-app.mjs`](../../scripts/dev-app.mjs): it resolves the environment, requires `API_URL`, and starts the web dev server (<http://localhost:3000>; `WEB_PORT` moves it) with hot reload and no prior build; workspace packages resolve to their TypeScript source. The browser talks to the dev server only, which proxies `/api/*` and `/health` to `API_URL` through Next's rewrites.

Environment, lowest to highest precedence: `.env`, the defaults of the launcher (`APP_ORIGIN` follows `WEB_PORT`), `.env.local` (gitignored), then variables already set in the shell. `${NAME}` and `${NAME:-fallback}` references are expanded. `pnpm dev -- --print` prints the resolved settings and exits.

### Without a backend

`NEXT_PUBLIC_API_MODE=mock pnpm dev` starts the app against a local MSW server whose handlers live in `apps/web/.local-mocks/` (never committed). The browser specs in `apps/web/e2e/mocked/` use a stub API of their own; see [testing.md](testing.md).

## Run the checks

```bash
pnpm --filter @squad/web exec vitest run <path>   # one test file; prefer it over a whole package
pnpm turbo run typecheck lint:types test          # every package, cached by Turbo
pnpm exec biome check .                           # format and lint
pnpm test:scripts                                 # repository tooling: guards, deploy scripts, quality ratchet
```

`pnpm turbo run test` builds the workspace libraries it depends on first. The scripts suite drives shell scripts and sockets and runs on Linux; on Windows use WSL.

## Hooks

`pnpm install` installs the lefthook hooks (`.config/lefthook.yml`): the pre-commit hook runs Biome and gitleaks on what you stage, the pre-push hook is the branch guard and the checklist ([ci.md](ci.md#pre-push-checklist)). They need `gitleaks` on `PATH`.
