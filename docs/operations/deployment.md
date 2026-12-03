# Deployment

The panel deploys as two containers behind each other: **web** (the Next.js standalone server) and **Caddy** (TLS and reverse proxy). There is no database, queue or host daemon to deploy; the web container is pointed at [garnison-backend](https://github.com/deadline-squad/garnison-backend) with `API_URL`. Settings: [environment-variables.md](environment-variables.md).

## Install on a host

Prerequisites: Docker Engine with Compose v2.

```bash
git clone https://github.com/seregatipich/squad-admin-panel.git
cd squad-admin-panel
cp .env.example .env            # set API_URL, APP_DOMAIN, TLS_ISSUER, ACME_EMAIL
docker compose up -d --build    # COMPOSE_FILE in .env selects infrastructure/docker/compose.yml
```

Caddy serves `https://<APP_DOMAIN>/` (and the host IP) with `TLS_ISSUER=internal` (self-signed, for a LAN or dev install) or `acme` (Let's Encrypt, needs a public domain and `ACME_EMAIL`). Compose refuses to start without `API_URL`. To update: `git pull && docker compose up -d --build`.

## Dev stand

Every push to `dev` deploys the development stand with no test gate (`ci` runs on `master`). [`.github/workflows/deploy.yml`](../../.github/workflows/deploy.yml) runs on the stand host itself (the self-hosted `squad-deploy` runner):

1. `infrastructure/operations/ensure-builder.sh` makes sure the bounded `stand-build` BuildKit builder exists (it caps CPU and memory so a deploy cannot starve the host).
2. `docker buildx bake --file infrastructure/docker/docker-bake.hcl --load release` builds `squad-panel/web:<sha>` and `squad-panel/caddy:<sha>` from [`web.Dockerfile`](../../infrastructure/docker/web.Dockerfile) and [`caddy-duckdns.Dockerfile`](../../infrastructure/docker/caddy-duckdns.Dockerfile); nothing is pushed to or pulled from a registry.
3. `infrastructure/operations/deploy-release.sh` re-tags each image by content (`squad-panel/<image>:img-<image id>`), so an unchanged service keeps its reference and is not recreated, refuses a `.git` or a hand-edited Caddyfile in the app directory, and syncs the checkout into `~/apps/squad-admin-panel` (the env files, the release records and the `data/` directory of earlier releases stay).
4. `infrastructure/operations/deploy-stand.sh` validates `.env.stand` (`APP_DOMAIN`, `ACME_EMAIL`, `DUCKDNS_TOKEN`, `API_URL`), exits early when nothing differs from the running release, otherwise runs `compose up -d --remove-orphans`, waits until the recreated services are healthy and probes `/health` through Caddy (Caddy → web → garnison-backend). Only then is the release recorded in `.release.env` (the previous one moves to `.release.prev.env`).
5. The workflow finishes with a public health check of `${STAND_URL}/health`.

`/health` is garnison-backend's, proxied by the web app, so a green deploy also proves the stand can reach the backend.

### Roll back or redeploy

```bash
gh workflow run deploy.yml --ref dev -f sha=<sha>        # redeploy any commit on dev
bash infrastructure/operations/rollback-stand.sh         # on the stand host: back to .release.prev.env
```

`rollback-stand.sh` hands the previous release's images to `deploy-stand.sh`, so it recreates only what differs; run twice it returns to where it started. The panel owns no schema, so there is nothing to migrate back.

### CI runners

The self-hosted `squad-ci` and `squad-deploy` runners on the stand host are installed by `infrastructure/operations/install-ci-runner.sh` and kept tidy by `runner-maintenance.sh`; see [ci.md](../development/ci.md).

## Container topology

- `caddy` is the only service that publishes ports (`80`/`443` for an install, `443` on the stand). Networks: `edge` (outbound-capable) and `app` (internal).
- `web` joins `app` and `edge` (it must reach garnison-backend), publishes nothing, and runs as the image's unprivileged `node` user with a read-only root, no capabilities and `no-new-privileges`. Its `/app/apps/web/.next/cache` is a tmpfs owned by uid 1000.
- Images are labelled `panel.preserve=true` so a prune on the host keeps the previous release for a rollback.
