FROM node:26-bookworm-slim@sha256:3ffc19ea878019d9e9ae8971732ad4a03cda44f167107173174b60ed7c65bed3 AS base
ARG PNPM_VERSION=9.15.0
ARG COREPACK_VERSION=0.36.0
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
# Node 25+ no longer ships corepack, so install it from npm at a pinned version.
RUN npm install --global "corepack@${COREPACK_VERSION}"
RUN corepack enable && \
    for attempt in 1 2 3; do \
      if corepack prepare "pnpm@${PNPM_VERSION}" --activate && \
         test "$(pnpm --version)" = "$PNPM_VERSION"; then \
        exit 0; \
      fi; \
      test "$attempt" -eq 3 || sleep "$((attempt * 5))"; \
    done; \
    exit 1
WORKDIR /app

# The lockfile, the dependency patches and every workspace package.json, and
# nothing else. This step reruns on any context change, but its output only
# changes with a manifest or a patch, and BuildKit keys `COPY --from=manifests`
# on that content: a source-only commit reuses both install layers below.
FROM base AS manifests
RUN --mount=type=bind,target=/context \
    cd /context && \
    cp -r pnpm-lock.yaml pnpm-workspace.yaml patches /app/ && \
    find . -name node_modules -prune -o -name package.json -print0 | \
      xargs -0 cp --parents -t /app

# Build toolchain: the workspace closure of the api, the workers and the web
# app with devDependencies, plus the root package for turbo. The api, web and
# worker Dockerfiles share this stage and `builder` instruction for instruction:
# a bake of the release group then has one vertex for each, so the shared
# packages are installed and compiled once instead of once per image, and each
# image copies its part of /out (scripts/images.test.ts keeps the stages equal).
FROM base AS deps
COPY --from=manifests /app/ ./
RUN pnpm install --frozen-lockfile --store-dir /pnpm/store \
      --filter "@squad/api..." --filter "@squad/workers..." --filter "@squad/web..." \
      --filter squad-admin-panel

# What the runtime ships: a clean production install, not a prune of `deps`,
# so no devDependency sits in a lower layer. It installs offline from the
# store `deps` already downloaded; the rw mount discards the store afterwards.
# Dependencies' source maps and ssh2's test fixtures (private keys that
# secret scanners flag) are deleted in the same layer; the panel's own maps
# live outside node_modules (copied from `builder`) and stay for
# --enable-source-maps.
FROM base AS prod-deps
COPY --from=manifests /app/ ./
RUN --mount=type=bind,from=deps,source=/pnpm/store,target=/pnpm/store,rw \
    pnpm install --frozen-lockfile --prod --offline --store-dir /pnpm/store \
      --filter "@squad/workers..." && \
    find /app -type d -path '*/node_modules/*/ssh2/test' -prune -exec rm -rf {} + && \
    find /app -type f -path '*/node_modules/*' -name '*.map' -delete

# One turbo run builds the api, the workers (one package, @squad/workers:
# src/<worker>/ builds to dist/<worker>/) and the web app with their workspace
# packages, in dependency order and in parallel where the graph allows. Two
# BuildKit cache mounts outlive this stage: turbo's cache, so a rebuild
# recompiles only the packages whose inputs changed, and Next's webpack cache
# (.next/cache), so a rebuilt web app does not start from scratch. /out/<image>
# gathers what each runtime runs, at the paths it runs it from: for the api
# the dist of its own workspace packages (the closure of apps/api/package.json)
# plus the migrations the migrator service reads from /app/packages/db/drizzle;
# for the workers every package's dist; for the web app the standalone server.
# `output: 'standalone'` (next.config.mjs) emits a server.js with only the files
# the build traced as used, node_modules and the workspace packages' dist
# included, so no separate production install is shipped and the packages the
# server never loads (musl swc/sharp, monaco-editor, Playwright) are not traced. The standalone output leaves out
# `.next/static` and `public/`, so they are copied next to it: the static chunks
# and the vendored Monaco bundle. The config (rewrites, security headers,
# redirects) is embedded in server.js. The webpack cache mount is not part of
# the layer, but the copy picks its contents up, so it is deleted.
FROM deps AS builder
ENV TURBO_TELEMETRY_DISABLED=1
ENV NEXT_TELEMETRY_DISABLED=1
COPY turbo.json ./
COPY .config/tsconfig.base.json ./.config/
COPY packages/shared-config packages/shared-config
COPY packages/shared-types packages/shared-types
COPY packages/bridge-client packages/bridge-client
COPY packages/chat-ingest packages/chat-ingest
COPY packages/diag packages/diag
COPY packages/db packages/db
COPY packages/steam-api packages/steam-api
COPY packages/worker-kit packages/worker-kit
COPY apps/api apps/api
COPY apps/workers apps/workers
COPY apps/web apps/web
RUN --mount=type=cache,id=squad-apps-turbo,target=/turbo-cache,sharing=locked \
    --mount=type=cache,id=squad-web-next,target=/app/apps/web/.next/cache,sharing=locked \
    pnpm turbo run build --filter=@squad/api... --filter=@squad/workers --filter=@squad/web... \
      --cache=local:rw --cache-dir=/turbo-cache && \
    mkdir -p /out/api /out/workers /out/web && \
    cp -a --parents packages/shared-config/dist packages/shared-types/dist \
      packages/bridge-client/dist packages/diag/dist packages/db/dist packages/steam-api/dist \
      packages/db/drizzle apps/api/dist /out/api/ && \
    cp -a --parents packages/*/dist apps/workers/dist /out/workers/ && \
    cp -a apps/web/.next/standalone/. /out/web/ && \
    cp -a --parents apps/web/.next/static apps/web/public /out/web/ && \
    rm -rf /out/web/apps/web/.next/cache

# The runtime starts from the pinned Node image, not from `base`: it needs
# neither corepack nor pnpm (the commands below start node directly), and
# npm/npx carry most of the image's known vulnerabilities for a tool nothing
# runs. Setuid binaries are of no use to an image that runs as `node` under
# no-new-privileges.
FROM node:26-bookworm-slim@sha256:3ffc19ea878019d9e9ae8971732ad4a03cda44f167107173174b60ed7c65bed3 AS runtime
# Spared by the panel's docker prune (--filter label!=panel.preserve=true) so the
# previous release stays loaded for infrastructure/operations/rollback-stand.sh.
LABEL panel.preserve=true
ENV NODE_ENV=production
# systemd provides journalctl for worker-diag-flush's journald forwarding; it
# is installed for every worker because they share this image.
RUN apt-get update && \
    apt-get install -y --no-install-recommends systemd && \
    rm -rf /var/lib/apt/lists/* \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \
  && find / -xdev -perm /6000 -type f -exec chmod a-s {} +
COPY --from=prod-deps /app /app
# Every worker is in this one image: production pulls a single `workers` image
# and each compose service picks its worker with WORKER at run time, so a
# release carries one worker layer set instead of twenty.
COPY --from=builder /out/workers /app
# A build-arg default keeps per-worker builds (infrastructure/docker/compose.yml) working;
# the shared production image leaves it empty and compose sets WORKER.
ARG WORKER=
ENV WORKER=$WORKER
WORKDIR /app/apps/workers
# GeoLite2 database written by worker-log-ingest (GEOIP_DATA_DIR); owned by the
# unprivileged user so a named volume mounted here is writable.
RUN mkdir -p /var/lib/panel-geoip && chown node /var/lib/panel-geoip
# The services read their secrets from the file <NAME>_FILE names (Docker secrets on the stand)
# themselves, with readSecretEnv of @squad/shared-config, so no value is in the process
# environment. infrastructure/operations/deploy-stand.sh refuses a release without this label.
LABEL panel.secret-files=true
# Unprivileged by default (#47). Compose gives every worker the panel GID as
# its primary group (bridge socket, group-readable secrets).
USER node
CMD ["sh", "-c", "test -n \"$WORKER\" || { echo 'WORKER is not set' >&2; exit 64; }; exec node --enable-source-maps \"dist/$WORKER/index.js\""]
