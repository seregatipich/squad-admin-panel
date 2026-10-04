FROM node:22-bookworm-slim@sha256:43ac6c60b8f89723f746e8a92ce91abd5017e627ce1ddfe4238355d3a30b772c AS base
ARG PNPM_VERSION=9.15.0
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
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

# The lockfile and every workspace package.json, and nothing else. This step
# reruns on any context change, but its output only changes with a manifest,
# and BuildKit keys `COPY --from=manifests` on that content: a source-only
# commit reuses both install layers below.
FROM base AS manifests
RUN --mount=type=bind,target=/context \
    cd /context && \
    cp pnpm-lock.yaml pnpm-workspace.yaml /app/ && \
    find . -name node_modules -prune -o -name package.json -print0 | \
      xargs -0 cp --parents -t /app

# Build toolchain: the web app's workspace closure with devDependencies, plus
# the root package for turbo.
FROM base AS deps
COPY --from=manifests /app/ ./
RUN pnpm install --frozen-lockfile --store-dir /pnpm/store \
      --filter "@squad/web..." --filter squad-admin-panel

# What the runtime ships: a clean production install, not a prune of `deps`,
# so no devDependency (Playwright, Vitest, Tailwind, TypeScript, #252) sits in
# a lower layer. It installs offline from the store `deps` already downloaded;
# the rw mount discards the store afterwards. pnpm still installs three groups
# of packages the server never loads, which are removed here so they are not
# shipped: the musl builds of @next/swc and sharp (the base image is glibc);
# monaco-editor, only a peer of @monaco-editor/react, because the editor is
# served from the vendored public/monaco bundle; and @playwright/test with its
# playwright packages, an optional peer of next that the lockfile resolves to
# the workspace's devDependency. The links left dangling by the removal are
# deleted, so each of them resolves as "not installed", which next tolerates.
FROM base AS prod-deps
COPY --from=manifests /app/ ./
RUN --mount=type=bind,from=deps,source=/pnpm/store,target=/pnpm/store,rw \
    pnpm install --frozen-lockfile --prod --offline --store-dir /pnpm/store \
      --filter "@squad/web..." && \
    rm -rf node_modules/.pnpm/@next+swc-linux-x64-musl@* \
           node_modules/.pnpm/@img+sharp-linuxmusl-x64@* \
           node_modules/.pnpm/@img+sharp-libvips-linuxmusl-x64@* \
           node_modules/.pnpm/monaco-editor@* \
           node_modules/.pnpm/@playwright+test@* \
           node_modules/.pnpm/playwright@* \
           node_modules/.pnpm/playwright-core@* && \
    find node_modules apps/web/node_modules packages/*/node_modules -xtype l -delete

# One turbo run builds the web app and its workspace packages in dependency
# order. Two BuildKit cache mounts outlive this stage: turbo's cache, so a
# rebuild recompiles only the packages whose inputs changed, and Next's
# webpack cache (.next/cache), so a rebuilt app does not start from scratch.
# /out gathers what `next start` serves, at the paths it serves them from: the
# build without its webpack cache (a mount is not part of the layer, but the
# copy picks its contents up, so they are deleted from /out), public/ with the
# vendored Monaco bundle, the config (rewrites, security headers) and the packages' dist.
FROM deps AS builder
ENV TURBO_TELEMETRY_DISABLED=1
ENV NEXT_TELEMETRY_DISABLED=1
COPY turbo.json ./
COPY packages/tsconfig.base.json packages/
COPY packages/shared-config packages/shared-config
COPY packages/shared-types packages/shared-types
COPY apps/web apps/web
RUN --mount=type=cache,id=squad-web-turbo,target=/turbo-cache,sharing=locked \
    --mount=type=cache,id=squad-web-next,target=/app/apps/web/.next/cache,sharing=locked \
    pnpm turbo run build --filter=@squad/web... --cache=local:rw --cache-dir=/turbo-cache && \
    mkdir /out && \
    cp -a --parents packages/*/dist apps/web/.next apps/web/public apps/web/next.config.mjs /out/ && \
    rm -rf /out/apps/web/.next/cache

FROM base AS runtime
# Spared by the panel's docker prune (--filter label!=panel.preserve=true) so the
# previous release stays loaded for scripts/rollback-stand.sh.
LABEL panel.preserve=true
ENV NODE_ENV=production
ENV PORT=3000
# node:22-bookworm-slim ships a non-root `node` user (uid/gid 1000); the
# publicly reachable Next.js server needs neither root nor the panel
# bridge/PANEL_GID (only api does), so everything is copied owned by it. A
# recursive chown after the copies would instead rewrite every file into a second,
# equally large layer.
COPY --from=prod-deps --chown=node:node /app /app
COPY --from=builder --chown=node:node /out /app
USER node
WORKDIR /app/apps/web
# Run as the image's unprivileged `node` user (#47). Next writes only its
# image-optimisation cache. next is started directly: `pnpm start` goes through
# corepack, whose pnpm was activated into root's home at build time.
RUN mkdir -p .next/cache
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# The prod-deps install creates apps/web/node_modules/.bin/next as a symlink
# to next/dist/bin/next. Running it directly makes the Next.js server PID 1
# (correct SIGTERM handling, no extra pnpm process holding memory) instead of
# going through the pnpm CLI as an intermediate wrapper process.
CMD ["node_modules/.bin/next", "start", "--port", "3000"]
