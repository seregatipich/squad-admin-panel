# Environment variables

The panel is a frontend: it reads no database or queue setting. Everything it needs from outside is the address of [garnison-backend](https://github.com/deadline-squad/garnison-backend) (`API_URL`) and, for the stack that serves it, the settings of the reverse proxy. Compose reads `.env` (`.env.stand` plus `.release.env` on the stand host) to interpolate `${VAR}` references in the compose file; a variable reaches a container only through that service's `environment:` block. The template is [`.env.example`](../../.env.example).

| Name | Required | Default | Environment | Description | Sensitive |
|---|---:|---|---|---|---|
| `API_URL` | yes | — | web, compose | Base URL of garnison-backend. The Next server reads it at run time for server-side fetches, and `next build` freezes it into the `/api/*` and `/health` rewrites (see [web configuration](../components/web/configuration.md)). Compose refuses to start `web` without it. | no |
| `APP_ORIGIN` | no | `http://localhost:<WEB_PORT>` under `pnpm dev` | web | Public origin of the panel (for example `https://panel.example`): the base of absolute links and the origin the backend's CSRF guard sees. | no |
| `WEB_PORT` | no | `3000` | `pnpm dev` | Port of the web dev server (`scripts/dev-app.mjs`); `APP_ORIGIN` follows it unless set. | no |
| `WEB_IMAGE` / `CADDY_IMAGE` | the stand host | — | infrastructure/docker/compose.stand.yml | Local image references (`squad-panel/<image>:img-<image id prefix>`) the deploy workflow built on the host; `infrastructure/operations/deploy-stand.sh` records them in `.release.env`. | no |
| `APP_DOMAIN` | yes | `admin.localhost` | caddy | FQDN under which Caddy serves the panel. Required on the stand. | no |
| `APP_IP` | no | `127.0.0.1` | caddy (install) | Host IP Caddy also answers on with a certificate. | no |
| `TLS_ISSUER` | no | `internal` | caddy (install) | `internal` (Caddy self-signed, for a LAN or dev install) or `acme` (Let's Encrypt). The stand always uses ACME through DuckDNS. | no |
| `ACME_EMAIL` | with `TLS_ISSUER=acme`; always on the stand | `admin@example.com` | caddy | Contact email for Let's Encrypt, which rejects `example.com` addresses; `deploy-stand.sh` stops on one. | no |
| `DUCKDNS_TOKEN` | the stand | — | caddy (stand) | DuckDNS API token for the DNS-01 certificate challenge. | yes |
| `CADDYFILE_SHA` | the stand host | — | caddy (stand) | Hash of the Caddyfile, from `.release.env`: a Caddyfile edit recreates the container. | no |
| `CADDY_PROFILE` | no | `install` | caddy | Which sites of `infrastructure/caddy/Caddyfile` are served: `install` or `stand`. Set by the compose files. | no |
| `CADDY_HTTP_PORT` / `CADDY_HTTPS_PORT` | no | `80` / `443` | infrastructure/docker/compose.yml | Published ports of an install; a second checkout on the same machine needs its own. | no |
| `SQUADCALC_UPSTREAM` / `PUREPATH_UPSTREAM` | no | `host.docker.internal:9910` / `:3010` | caddy (stand) | Services on the stand host that Caddy proxies to under subdomains of `APP_DOMAIN`. | no |
| `COMPOSE_FILE` | no | `infrastructure/docker/compose.yml` | compose | Lets a plain `docker compose ...` in the repository root find the stack. | no |
| `HEALTH_TIMEOUT` | no | `180` | `deploy-stand.sh` | Seconds the deploy waits for recreated services to become healthy. | no |
| `NEXT_PUBLIC_API_MODE` | no | — | web build | `mock` builds the app against the local mock API of `apps/web/.local-mocks/` (never committed); unset talks to `API_URL`. | no |
| `SAP_SHOW_ALL_SECTIONS` | no | — | web (tests) | `1` shows every navigation section, including those hidden by `apps/web/src/lib/features.ts`; the unit suites of the full nav tree set it in `vitest.config.ts`, the app never does. | no |
| `OPENAPI_JSON` | no | `packages/api-client/openapi.json` | `pnpm --filter @squad/api-client generate` | Path or URL of the backend's `GET /api/v1/openapi.json` document the typed client is generated from. | no |
