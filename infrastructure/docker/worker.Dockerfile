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

# Build toolchain: the workers package's workspace closure with
# devDependencies, plus the root package for turbo.
FROM base AS deps
COPY --from=manifests /app/ ./
RUN pnpm install --frozen-lockfile --store-dir /pnpm/store \
      --filter "@squad/workers..." --filter squad-admin-panel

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

# Every worker is built into the one image: production pulls a single
# `workers` image and each compose service picks its worker with WORKER at
# run time, so a release carries one worker layer set instead of twenty. The
# workers are one package (@squad/workers: src/<worker>/ builds to
# dist/<worker>/); one turbo run builds it and its workspace packages in
# dependency order, in parallel where the graph allows. Only the workspace
# packages the workers depend on are copied (the closure of
# apps/workers/package.json; one left out fails this build, and the image
# invariants live in scripts/images.test.ts), so a change to any other
# package leaves this layer cached. Turbo's cache sits
# in a BuildKit cache mount, which outlives the stage: a rebuild after a source
# change recompiles only the packages whose inputs changed. /out gathers every
# dist at the path the runtime runs it from.
FROM deps AS builder
ENV TURBO_TELEMETRY_DISABLED=1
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
COPY apps/workers apps/workers
RUN --mount=type=cache,id=squad-workers-turbo,target=/turbo-cache,sharing=locked \
    pnpm turbo run build --filter=@squad/workers --cache=local:rw --cache-dir=/turbo-cache && \
    mkdir /out && \
    cp -a --parents packages/*/dist apps/workers/dist /out/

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
COPY --from=builder /out /app
# A build-arg default keeps per-worker builds (infrastructure/docker/compose.yml) working;
# the shared production image leaves it empty and compose sets WORKER.
ARG WORKER=
ENV WORKER=$WORKER
WORKDIR /app/apps/workers
# GeoLite2 database written by worker-log-ingest (GEOIP_DATA_DIR); owned by the
# unprivileged user so a named volume mounted here is writable.
RUN mkdir -p /var/lib/panel-geoip && chown node /var/lib/panel-geoip
# Exports NAME from the file NAME_FILE names (Docker secrets on the stand) and
# execs the command; with no NAME_FILE it only execs. See the script.
COPY --chmod=0755 infrastructure/docker/load-secrets-entrypoint.sh /usr/local/bin/load-secrets
ENTRYPOINT ["/usr/local/bin/load-secrets"]
# Unprivileged by default (#47). Compose gives every worker the panel GID as
# its primary group (bridge socket, group-readable secrets).
USER node
CMD ["sh", "-c", "test -n \"$WORKER\" || { echo 'WORKER is not set' >&2; exit 64; }; exec node --enable-source-maps \"dist/$WORKER/index.js\""]
