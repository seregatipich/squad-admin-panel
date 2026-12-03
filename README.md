# Squad Admin Panel

The web frontend of the Squad admin panel: a Next.js dashboard for managing Squad dedicated servers, players, roles and the audit trail from a browser. The UI is Russian-only.

The panel has **no backend of its own**. Everything it shows and does goes through [garnison-backend](https://github.com/deadline-squad/garnison-backend), a separate project; this repository holds the web app, the typed client for that backend's API, and what serves the app on a host.

## Run it

**Prerequisites:** Docker Engine with Compose v2.

```bash
git clone https://github.com/seregatipich/squad-admin-panel.git
cd squad-admin-panel
cp .env.example .env     # set API_URL (garnison-backend), APP_DOMAIN, TLS_ISSUER, ACME_EMAIL
docker compose up -d --build
```

Open `https://<APP_DOMAIN>/`. Details, the dev-stand deploy and rollback: [docs/operations/deployment.md](docs/operations/deployment.md); every setting: [docs/operations/environment-variables.md](docs/operations/environment-variables.md).

## Develop

**Prerequisites:** Node 26 and pnpm 9 (`packageManager` pins the exact version; never npm or yarn).

```bash
pnpm install
echo 'API_URL=https://<garnison-backend>' > .env.local
pnpm dev                       # web dev server on http://localhost:3000, proxying /api to API_URL
pnpm --filter @squad/web exec vitest run <path>   # one test file
pnpm turbo run typecheck lint:types test          # the checks of every package
pnpm test:scripts              # repository tooling tests (guards, deploy scripts, quality ratchet)
```

No backend at hand? `NEXT_PUBLIC_API_MODE=mock` runs the app against local mocks. More: [docs/development/local-development.md](docs/development/local-development.md).

## Repository layout

```
apps/web              Next.js app (pages, design system, live-bus client)
packages/api-client   typed HTTP/WebSocket client for garnison-backend
packages/shared-types types and schemas shared with the backend contract
packages/shared-config permission registry and constants that mirror backend rules
infrastructure/       web and Caddy images, compose files, Caddyfile, deploy scripts
scripts/              branch-model guards, pre-push checklist, tooling and their tests
docs/                 documentation (start at docs/README.md)
```

## Docs

[docs/README.md](docs/README.md) is the table of contents. Contributor rules, including the branch model (`dev` integration branch, `master` fast-forwarded from it), are in [.claude/CLAUDE.md](.claude/CLAUDE.md).

## License

MIT — see [LICENSE](LICENSE).

## History

Squad Admin Panel is created and maintained by Sergei Poluektov. Until 2026-09-16 it was
developed at `github.com/breaking-squad/squad-admin-panel`; it then moved here, to
`seregatipich/squad-admin-panel`, with its complete commit history and branches. The
copyright notice of that earlier home is kept in [LICENSE](LICENSE), as the MIT terms
require. Every contributor is recorded in `git log`. In 2026 the backend (API, workers, host
bridge, database) moved out of this repository into garnison-backend; the history before that
change still holds it.
