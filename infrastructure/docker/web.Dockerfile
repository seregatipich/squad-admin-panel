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
ENV PORT=3000
# The standalone server binds to $HOSTNAME, which Docker would otherwise set to
# the container id, unreachable from Caddy and the healthcheck.
ENV HOSTNAME=0.0.0.0
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \
  && find / -xdev -perm /6000 -type f -exec chmod a-s {} +
# node:26-bookworm-slim ships a non-root `node` user (uid/gid 1000); the
# publicly reachable Next.js server needs neither root nor the panel
# bridge/PANEL_GID (only api does), so everything is copied owned by it. A
# recursive chown after the copies would instead rewrite every file into a second,
# equally large layer.
COPY --from=builder --chown=node:node /out/web /app
USER node
WORKDIR /app/apps/web
# Run as the image's unprivileged `node` user (#47). Next writes only its
# image-optimisation cache. next is started directly: `pnpm start` goes through
# corepack, whose pnpm was activated into root's home at build time.
RUN mkdir -p .next/cache
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# The standalone server.js runs as PID 1 (correct SIGTERM handling, no pnpm or
# `next` CLI process in between) and keeps `next start`'s behaviour: the same
# routes manifest, middleware (per-request CSP nonce) and force-dynamic pages.
CMD ["node", "server.js"]
