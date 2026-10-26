#!/usr/bin/env bash
# Smoke-tests the images ci.yml built: the api can load its database client,
# every worker infrastructure/docker/compose.stand.yml runs is in the workers image, and the
# workers image refuses to start without WORKER (exit 64).
#
#   bash scripts/smoke-test-images.sh <repository> <tag>   # e.g. squad-ci <sha>
set -euo pipefail

[[ $# -eq 2 ]] || { echo "usage: smoke-test-images.sh <repository> <tag>" >&2; exit 2; }
repo=$1
tag=$2
cd "$(dirname "$0")/.."

docker run --rm --entrypoint node "${repo}/api:${tag}" --input-type=module -e "await import('postgres')"
echo "api: the postgres client loads"

workers=$(sed -n 's/^      WORKER: \([a-z0-9-]*\)$/\1/p' infrastructure/docker/compose.stand.yml)
[[ -n "$workers" ]] || { echo "no WORKER entries in infrastructure/docker/compose.stand.yml" >&2; exit 1; }
docker run --rm --entrypoint sh -e WORKERS="$workers" "${repo}/workers:${tag}" -c '
  for worker in $WORKERS; do
    test -f "/app/apps/workers/dist/${worker}/index.js" || { echo "missing worker ${worker}" >&2; exit 1; }
  done'
echo "workers: all $(wc -w <<<"$workers") compose workers are built"

status=0
docker run --rm "${repo}/workers:${tag}" >/dev/null 2>&1 || status=$?
[[ "$status" -eq 64 ]] || { echo "workers image without WORKER exited ${status}, expected 64" >&2; exit 1; }
echo "workers: exits 64 without WORKER"
