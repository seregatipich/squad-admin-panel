#!/usr/bin/env bash
# Deploy one release to the dev stand. Runs ON the stand host from the app directory, with
# .env.stand present. infrastructure/operations/deploy-release.sh calls it for every push to dev,
# infrastructure/operations/rollback-stand.sh for a rollback. Idempotent: safe to re-run.
#
# Nothing is built or pulled here. The deploy workflow builds the web and caddy images on this
# host and passes content-addressed tags (squad-panel/<image>:img-<image id>); this script records
# the release in .release.env (the one before it in .release.prev.env) and runs
# `compose up -d --remove-orphans`, which recreates only the services whose image or
# configuration changed, waits for exactly those to become healthy and probes /health through
# Caddy (Next proxies it to garnison-backend). The panel owns no database or backend: the stand's
# API_URL in .env.stand names garnison-backend.
#
# Environment:
#   RELEASE_SHA        required: the commit being deployed
#   WEB_IMAGE, CADDY_IMAGE
#                      required: local image references (squad-panel/<image>:img-<image id prefix>)
#   HEALTH_TIMEOUT     seconds to wait for recreated services (default 180)
set -euo pipefail

APP_DIR="${APP_DIR:-$HOME/apps/squad-admin-panel}"
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-180}"
COMPOSE_FILE="infrastructure/docker/compose.stand.yml"
COMPOSE_BASE_FILE="infrastructure/docker/compose.base.yml"
CADDYFILE="infrastructure/caddy/Caddyfile"
ENV_FILE=".env.stand"
RELEASE_FILE=".release.env"
PREVIOUS_FILE=".release.prev.env"
NEXT_FILE=".release.next.env"
# Release-file key and image name of each panel image, index for index.
IMAGE_KEYS=(WEB_IMAGE CADDY_IMAGE)
IMAGE_NAMES=(web caddy)

fatal() {
  echo "fatal: $*" >&2
  exit 1
}

[[ "$HEALTH_TIMEOUT" =~ ^[0-9]+$ ]] || fatal "HEALTH_TIMEOUT must be a non-negative integer (seconds; got '${HEALTH_TIMEOUT}')"
[[ "${RELEASE_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || fatal "RELEASE_SHA must be a full 40-character SHA (got '${RELEASE_SHA:-}')"
for key in "${IMAGE_KEYS[@]}"; do
  [[ -n "${!key:-}" ]] || fatal "$key is required"
  [[ "${!key}" =~ ^[A-Za-z0-9._/:@-]+$ ]] || fatal "$key '${!key}' is not a plain image reference"
done

cd "$APP_DIR"
[[ -f "$ENV_FILE" ]] || fatal "$APP_DIR/$ENV_FILE is missing (copy .env.example, fill APP_DOMAIN, ACME_EMAIL, DUCKDNS_TOKEN and API_URL)"

# Value of KEY in .env.stand, quotes stripped.
env_value() {
  local value
  value="$(sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1)"
  echo "${value//[\"\']/}"
}

app_domain="$(env_value APP_DOMAIN)"
[[ "$app_domain" =~ ^[A-Za-z0-9.-]+$ ]] || fatal "APP_DOMAIN in $APP_DIR/$ENV_FILE must be the stand's host name (got '${app_domain}')"
# compose.stand.yml refuses to start without these; fail here before any container is touched.
for required in ACME_EMAIL DUCKDNS_TOKEN API_URL; do
  [[ -n "$(env_value "$required")" ]] || fatal "$required in $APP_DIR/$ENV_FILE must be set"
done
[[ "$(env_value ACME_EMAIL)" != *@example.com ]] ||
  fatal "ACME_EMAIL in $APP_DIR/$ENV_FILE must be a real address: Let's Encrypt rejects example.com"

# start_interval (compose.stand.yml) needs Docker Engine 25+.
engine_major="$(docker version --format '{{.Server.Version}}' 2>/dev/null | cut -d. -f1 || true)"
[[ "$engine_major" =~ ^[0-9]+$ && "$engine_major" -ge 25 ]] || fatal "Docker Engine 25+ is required (got '${engine_major:-none}')"

release_value() {
  [[ -f "$1" ]] || return 0
  sed -n "s/^$2=//p" "$1" | tail -n 1
}

caddyfile_sha="$(sha256sum < "$CADDYFILE" | cut -d' ' -f1)"
{
  echo "RELEASE_SHA=${RELEASE_SHA}"
  for i in "${!IMAGE_KEYS[@]}"; do
    key="${IMAGE_KEYS[$i]}"
    echo "${key}=${!key}"
  done
  echo "CADDYFILE_SHA=${caddyfile_sha}"
  echo "APP_VERSION=${RELEASE_SHA}"
} >"$NEXT_FILE"

# Nothing differs from the running release (docs, tests): leave before any Docker call.
config_sha="$(cat "$COMPOSE_FILE" "$COMPOSE_BASE_FILE" "$ENV_FILE" | sha256sum | cut -d' ' -f1)"
echo "CONFIG_SHA=${config_sha}" >>"$NEXT_FILE"
if [[ -f "$RELEASE_FILE" ]] && cmp -s "$NEXT_FILE" "$RELEASE_FILE"; then
  echo "==> Release ${RELEASE_SHA:0:12} is already running with the same images and configuration; nothing to do"
  rm -f "$NEXT_FILE"
  exit 0
fi

for image in "${IMAGE_KEYS[@]}"; do
  docker image inspect "${!image}" >/dev/null 2>&1 || fatal "${!image} is not on this host; build it with infrastructure/docker/docker-bake.hcl first"
done

# Every compose call reads .env.stand and then the release file (Compose 2.17+ merges them, the
# last one wins).
compose() {
  docker compose --env-file "$ENV_FILE" --env-file "$NEXT_FILE" -f "$COMPOSE_FILE" "$@"
}

before="$(compose ps -a --format '{{.Service}} {{.ID}}' 2>/dev/null | LC_ALL=C sort || true)"
compose up -d --remove-orphans
after="$(compose ps -a --format '{{.Service}} {{.ID}}' 2>/dev/null | LC_ALL=C sort || true)"

# Wait for exactly the services that were (re)created, then require every service healthy.
echo "==> Waiting up to ${HEALTH_TIMEOUT}s for the stack to become healthy"
deadline=$((SECONDS + HEALTH_TIMEOUT))
while :; do
  unhealthy="$(compose ps --format '{{.Service}} {{.State}} {{.Health}}' 2>/dev/null | awk '$2 != "running" || ($3 != "healthy" && $3 != "")' || true)"
  [[ -z "$unhealthy" ]] && break
  if ((SECONDS >= deadline)); then
    echo "$unhealthy" >&2
    compose logs --tail 40 >&2 || true
    fatal "services not healthy within ${HEALTH_TIMEOUT}s; the previous release is kept in ${PREVIOUS_FILE}"
  fi
  sleep 2
done

# /health through Caddy: Caddy -> web -> garnison-backend (/api/v1/health).
for _ in $(seq 1 30); do
  if curl -fs --resolve "${app_domain}:443:127.0.0.1" "https://${app_domain}/health" >/dev/null; then
    healthy=1
    break
  fi
  sleep 2
done
[[ "${healthy:-0}" == 1 ]] || fatal "https://${app_domain}/health did not answer 200 through Caddy within ~60s (is garnison-backend reachable at API_URL?)"

# The release is recorded only once it is healthy: the previous one stays available to rollback-stand.sh.
[[ -f "$RELEASE_FILE" ]] && cp "$RELEASE_FILE" "$PREVIOUS_FILE"
mv "$NEXT_FILE" "$RELEASE_FILE"
[[ "$before" == "$after" ]] || echo "==> Recreated containers: $(diff <(echo "$before") <(echo "$after") | grep -c '^>' || true)"
compose ps
echo "==> Release ${RELEASE_SHA:0:12} is live on https://${app_domain}"
