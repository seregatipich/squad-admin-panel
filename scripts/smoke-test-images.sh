#!/usr/bin/env bash
# Smoke-tests the images ci.yml built: the api can load its database client,
# every worker infrastructure/docker/compose.base.yml runs is in the workers image, the
# workers image refuses to start without WORKER (exit 64), and neither image holds a secret
# in its process environment when the secrets are mounted as files (how both deployments run).
#
#   bash scripts/smoke-test-images.sh <repository> <tag>   # e.g. squad-ci <sha>
set -euo pipefail

[[ $# -eq 2 ]] || { echo "usage: smoke-test-images.sh <repository> <tag>" >&2; exit 2; }
repo=$1
tag=$2
cd "$(dirname "$0")/.."

docker run --rm --entrypoint node "${repo}/api:${tag}" --input-type=module -e "await import('postgres')"
echo "api: the postgres client loads"

workers=$(sed -n 's/^      WORKER: \([a-z0-9-]*\)$/\1/p' infrastructure/docker/compose.base.yml)
[[ -n "$workers" ]] || { echo "no WORKER entries in infrastructure/docker/compose.base.yml" >&2; exit 1; }
docker run --rm --entrypoint sh -e WORKERS="$workers" "${repo}/workers:${tag}" -c '
  for worker in $WORKERS; do
    test -f "/app/apps/workers/dist/${worker}/index.js" || { echo "missing worker ${worker}" >&2; exit 1; }
  done'
echo "workers: all $(wc -w <<<"$workers") compose workers are built"

status=0
docker run --rm "${repo}/workers:${tag}" >/dev/null 2>&1 || status=$?
[[ "$status" -eq 64 ]] || { echo "workers image without WORKER exited ${status}, expected 64" >&2; exit 1; }
echo "workers: exits 64 without WORKER"

# Every deployment mounts each secret as a file under /run/secrets and names it in <NAME>_FILE. The
# services read the file themselves, so the value is in no process environment (/proc/1/environ,
# crash dumps): PID 1 of each image, started through its own entrypoint, carries only the paths.
secret_names=(DATABASE_URL REDIS_URL SIDECAR_REDIS_URL APP_ENCRYPTION_KEY SESSION_SECRET PANEL_DB_PASSWORD)
secrets=$(mktemp -d)
trap 'rm -rf "$secrets"' EXIT
chmod 755 "$secrets"
secret_env=()
for name in "${secret_names[@]}"; do
  printf 'smoke-%s-%s\n' "$name" "$RANDOM$RANDOM" >"$secrets/$name"
  chmod 644 "$secrets/$name"
  secret_env+=(-e "${name}_FILE=/run/secrets/${name}")
done

for image in api workers; do
  secret_run=(docker run --rm -v "$secrets:/run/secrets:ro" "${secret_env[@]}" "${repo}/${image}:${tag}")
  environ=$("${secret_run[@]}" cat /proc/1/environ | tr '\0' '\n')
  for name in "${secret_names[@]}"; do
    value=$(<"$secrets/$name")
    ! grep -qF -- "$value" <<<"$environ" ||
      { echo "${image}: ${name} is in the environment of PID 1" >&2; exit 1; }
  done
  read_back=$("${secret_run[@]}" node --input-type=module -e "
    const { SECRET_ENV_NAMES, readSecretEnv } = await import('@squad/shared-config');
    for (const name of SECRET_ENV_NAMES) console.log(name + '=' + readSecretEnv(name));")
  for name in "${secret_names[@]}"; do
    grep -qxF -- "${name}=$(<"$secrets/$name")" <<<"$read_back" ||
      { echo "${image}: ${name} is not read from ${name}_FILE" >&2; exit 1; }
  done
  echo "${image}: no secret in PID 1's environment, all read from their files"
done
