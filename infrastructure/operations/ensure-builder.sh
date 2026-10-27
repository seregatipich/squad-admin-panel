#!/usr/bin/env bash
# Makes sure the bounded BuildKit builder every stand image build uses exists and
# runs, for the Docker user that calls it (ci.yml and deploy.yml run it before
# `docker buildx bake` and select the builder with BUILDX_BUILDER).
#
# The host's default builder runs inside dockerd with no CPU, memory or
# parallelism limit, so the four-to-five parallel image builds of one deploy
# (pnpm install, tsc and a Go build for each) filled all cores, and with the
# agent sessions and the other CI runs the host sat at a load of 40 to 60 and was
# rebooted by hand (#244). The builder here is a BuildKit container capped at
# BUILDER_CPUS cores (default 4 of 8) and BUILDER_MEMORY (default 5g, swap
# included), so a build can only slow itself down. The builder container is shared
# by every Docker user on the host; its layer cache lives in a Docker volume.
#
#   BUILDER_NAME    builder name (default stand-build)
#   BUILDER_CPUS    cores the builder may use (default 4)
#   BUILDER_MEMORY  memory limit of the builder container (default 5g)
set -euo pipefail

BUILDER_NAME="${BUILDER_NAME:-stand-build}"
BUILDER_CPUS="${BUILDER_CPUS:-4}"
BUILDER_MEMORY="${BUILDER_MEMORY:-5g}"
BUILDKIT_IMAGE="moby/buildkit:v0.32.0@sha256:1f8167fcb0eca5b7126353d35299386945cbb8949cc516c592a49f80cfce4fa2"
CONFIG="$(cd "$(dirname "${BASH_SOURCE[0]}")/../docker" && pwd)/buildkitd.toml"

if docker buildx inspect "$BUILDER_NAME" --bootstrap >/dev/null 2>&1; then
  echo "builder $BUILDER_NAME is running"
  exit 0
fi

# A leftover record of a builder whose container was removed would make `create` fail.
docker buildx rm "$BUILDER_NAME" >/dev/null 2>&1 || true
docker buildx create --name "$BUILDER_NAME" --driver docker-container \
  --driver-opt "image=$BUILDKIT_IMAGE,memory=$BUILDER_MEMORY,memory-swap=$BUILDER_MEMORY,cpu-period=100000,cpu-quota=$((BUILDER_CPUS * 100000)),restart-policy=unless-stopped" \
  --buildkitd-config "$CONFIG" --bootstrap
