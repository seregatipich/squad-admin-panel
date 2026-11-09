#!/usr/bin/env bash
# Deploy one release to the dev stand. Runs ON the stand host from the app
# directory, with .env.stand present. infrastructure/operations/deploy-release.sh calls it
# for every push to dev, infrastructure/operations/rollback-stand.sh for a rollback. Idempotent:
# safe to re-run.
#
# Nothing is built or pulled here. The deploy workflow builds the api, web,
# workers and caddy images on this host and passes content-addressed tags
# (squad-panel/<image>:img-<image id>); this script records the
# release in .release.env (the one before it in .release.prev.env) and touches
# only what differs from the running release:
#
#   nothing differs (docs, tests)  -> exit before any Docker call
#   an image differs               -> it must already be on this host
#   packages/db/drizzle or the     -> pg_dump into $BACKUP_DIR, then run the
#   database login differs            migrator; a failure stops the deploy
#                                     before any app container is replaced
#
# then `compose up -d --remove-orphans`, which recreates only the services
# whose image or configuration changed, waits for exactly those to become
# healthy (a recreated api must also answer /ready), and probes /health
# through Caddy.
#
# Before it decides anything, .env.stand is completed and turned into the
# stand's runtime inputs:
#
# - A missing REDIS_PASSWORD, REDIS_SIDECAR_PASSWORD, PANEL_DB_PASSWORD or
#   PANEL_DB_USER (default panel_app) is generated into .env.stand (see
#   ensure_env_secret), and a missing JOURNAL_GID is set to the host's
#   systemd-journal group. A RESTIC_REPOSITORY without a RESTIC_PASSWORD aborts
#   the deploy; an empty RESTIC_PASSWORD alone only warns (backups are an
#   opt-in profile). With a RESTIC_PASSWORD every compose call enables the
#   `backup` profile, so `up` reconciles the backup service like any other
#   (#208); its health (the age of the last snapshot) only warns.
# - The secrets reach the containers as Docker secrets: one file per secret is
#   written from .env.stand into SECRETS_DIR (mode 0700, outside the synced
#   tree; files 0640 in the panel group), and the directory and a hash of the
#   files are recorded in the release file. Compose mounts them under
#   /run/secrets (infrastructure/docker/compose.stand.yml); a changed secret changes the hash,
#   which recreates the services that mount it.
# - The api runs as uid 1000 only on a host whose bridge keeps the rnsquadjs
#   tree writable for the panel group (API_UID, see api_uid below); otherwise
#   it stays uid 0 until the operator re-runs infrastructure/operations/install-host-bridge.sh.
#
# Once something differs, and before any container is touched, the one-shots
# media-permissions and rnsquadjs-permissions bring the media volume and the
# sidecar config tree to the group-writable state the unprivileged api needs; a
# failure stops the deploy there.
#
# Environment:
#   RELEASE_SHA       required — the commit being deployed
#   API_IMAGE, WEB_IMAGE, WORKERS_IMAGE, CADDY_IMAGE
#                     required — local image references, for a release
#                     squad-panel/<image>:img-<image id prefix>
#   BACKUP_DIR        pre-migration dumps (default ~/backups); the newest
#                     5 are kept
#   SECRETS_DIR       where the secret files go (default
#                     ${XDG_CONFIG_HOME:-~/.config}/squad-admin-panel/secrets)
#   BRIDGE_TMPFILES   the host bridge's tmpfiles.d snippet that decides API_UID
#                     (default /etc/tmpfiles.d/panel-host-bridge.conf)
#   BRIDGE_UNIT_ENV   a file holding the output of `systemctl show panel-host-bridge
#                     -p Environment`, read instead of the live unit (tests)
#   BRIDGE_INPUTS_SYNC
#                     the command run with the checkout instead of
#                     `sudo -n infrastructure/operations/sync-bridge-inputs.sh` (tests)
#   HEALTH_TIMEOUT    seconds to wait for recreated services (default 180)
#   MIGRATE_LOCK_TIMEOUT_MS
#                     lock_timeout of the migrator in milliseconds (default 10000, 0
#                     disables): a migration queued behind a long api/worker
#                     transaction fails the deploy instead of blocking it
set -euo pipefail

APP_DIR="${APP_DIR:-$HOME/apps/squad-admin-panel}"
BACKUP_DIR="${BACKUP_DIR:-$HOME/backups}"
SECRETS_DIR="${SECRETS_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/squad-admin-panel/secrets}"
BRIDGE_TMPFILES="${BRIDGE_TMPFILES:-/etc/tmpfiles.d/panel-host-bridge.conf}"
BRIDGE_UNIT_ENV="${BRIDGE_UNIT_ENV:-}"
BRIDGE_INPUTS_SYNC="${BRIDGE_INPUTS_SYNC:-}"
# Where the host bridge reads its backup inputs: the root-owned copy sync_bridge_inputs refreshes.
bridge_inputs_dir="/usr/local/lib/panel-host-bridge/deploy"
# How many pre-migration dumps to keep.
KEPT_BACKUPS=5
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-180}"
MIGRATE_LOCK_TIMEOUT_MS="${MIGRATE_LOCK_TIMEOUT_MS:-10000}"
COMPOSE_FILE="infrastructure/docker/compose.stand.yml"
# The service definitions COMPOSE_FILE extends; part of the configuration too.
COMPOSE_BASE_FILE="infrastructure/docker/compose.base.yml"
CADDYFILE="infrastructure/caddy/Caddyfile"
ENV_FILE=".env.stand"
RELEASE_FILE=".release.env"
PREVIOUS_FILE=".release.prev.env"
NEXT_FILE=".release.next.env"
# Release-file key and image name of each panel image, index for index.
IMAGE_KEYS=(API_IMAGE WEB_IMAGE WORKERS_IMAGE CADDY_IMAGE)
IMAGE_NAMES=(api web workers caddy)
# Compose services that run to completion on every `up` instead of staying up.
ONE_SHOT_SERVICES=(media-permissions rnsquadjs-permissions)

fatal() {
  echo "fatal: $*" >&2
  exit 1
}

[[ "$MIGRATE_LOCK_TIMEOUT_MS" =~ ^[0-9]+$ ]] ||
  fatal "MIGRATE_LOCK_TIMEOUT_MS must be a non-negative integer (milliseconds; got '${MIGRATE_LOCK_TIMEOUT_MS}')"

cd "$APP_DIR"

if [[ ! -f "$ENV_FILE" ]]; then
  fatal "$APP_DIR/$ENV_FILE is missing (copy .env.example, fill the stand's secrets incl. APP_DOMAIN and DUCKDNS_TOKEN)"
fi
# The stand's public host name; compose and Caddy read it from the same file.
app_domain="$(sed -n 's/^APP_DOMAIN=//p' "$ENV_FILE" | tail -n 1)"
app_domain="${app_domain//[\"\']/}"
if [[ ! "$app_domain" =~ ^[A-Za-z0-9.-]+$ ]]; then
  fatal "APP_DOMAIN in $APP_DIR/$ENV_FILE must be the stand's host name (got '${app_domain}')"
fi
# infrastructure/docker/compose.stand.yml refuses to start without these; fail here with a
# clear message before any container is touched.
for required in ACME_EMAIL DUCKDNS_TOKEN; do
  value="$(sed -n "s/^${required}=//p" "$ENV_FILE" | tail -n 1)"
  value="${value//[\"\']/}"
  if [[ -z "$value" ]]; then
    fatal "$required in $APP_DIR/$ENV_FILE must be set (Let's Encrypt contact email / DuckDNS API token for the stand's TLS)"
  fi
done
if [[ "$(sed -n 's/^ACME_EMAIL=//p' "$ENV_FILE" | tail -n 1)" == *@example.com ]]; then
  fatal "ACME_EMAIL in $APP_DIR/$ENV_FILE must be a real address: Let's Encrypt rejects example.com"
fi
# Backups are opt-in (compose profile `backup`), so a stand without them still
# deploys. A repository configured without a password never gets a snapshot
# (restic refuses an empty one) and the first sign would be the missing backup
# on the day it is needed: stop here, and warn when nothing is set up at all.
restic_repository="$(sed -n 's/^RESTIC_REPOSITORY=//p' "$ENV_FILE" | tail -n 1)"
restic_repository="${restic_repository//[\"\']/}"
restic_password="$(sed -n 's/^RESTIC_PASSWORD=//p' "$ENV_FILE" | tail -n 1)"
restic_password="${restic_password//[\"\']/}"
if [[ -n "$restic_repository" && -z "$restic_password" ]]; then
  fatal "RESTIC_REPOSITORY is set in $APP_DIR/$ENV_FILE but RESTIC_PASSWORD is empty, so the backup service cannot take snapshots (generate one with: openssl rand -hex 32)"
fi
# Compose leaves a service of an inactive profile alone on `up`, so without the
# profile a deploy never recreates the backup container: it kept an old
# configuration on a network the databases had left, and every nightly run
# failed (#208).
compose_profiles=()
if [[ -z "$restic_password" ]]; then
  echo "warning: RESTIC_PASSWORD is empty in $APP_DIR/$ENV_FILE: this stand has no backups (the backup profile cannot run)" >&2
else
  compose_profiles=(--profile backup)
fi
if [[ ! "${RELEASE_SHA:-}" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]]; then
  fatal "RELEASE_SHA must name the release (got '${RELEASE_SHA:-}')"
fi
for i in "${!IMAGE_KEYS[@]}"; do
  key="${IMAGE_KEYS[$i]}"
  # The references end up in an env file compose interpolates, so only plain
  # registry/name characters and a tag or digest get through.
  if [[ ! "${!key:-}" =~ ^[a-z0-9][a-z0-9._/-]*(:[A-Za-z0-9._-]{1,128}|@sha256:[0-9a-f]{64})$ ]]; then
    fatal "$key must be an image reference such as squad-panel/${IMAGE_NAMES[$i]}:img-<id> (got '${!key:-}')"
  fi
done
# Compose prefers the process environment over any --env-file, so a stray
# APP_VERSION, CADDYFILE_SHA, API_UID, PANEL_SECRETS_DIR or SECRETS_SHA in the
# caller's shell would override the release file below; the image variables
# are written there verbatim.
# COMPOSE_PROFILES would switch profiles on behind the decision above.
unset APP_VERSION CADDYFILE_SHA API_UID PANEL_SECRETS_DIR SECRETS_SHA COMPOSE_PROFILES
for dependency in packages/db/drizzle "$CADDYFILE" "$COMPOSE_FILE" "$COMPOSE_BASE_FILE"; do
  [[ -e "$dependency" ]] || fatal "$APP_DIR/$dependency is missing"
done

# Redis requires a password for the panel and one for the rnsquadjs sidecar's
# ACL user (#32), and compose refuses to start without them. A .env.stand from
# before that gets them generated once (hex, since they are embedded in
# redis:// URLs); an existing value is never rotated.
ensure_env_secret() {
  local key="$1"
  grep -qE "^${key}=.+" "$ENV_FILE" && return 0
  set_missing_env_value "$key" "$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
}

# Writes KEY=VALUE into .env.stand, filling an empty KEY= line or appending one.
set_missing_env_value() {
  local key="$1" value="$2" updated
  if grep -qE "^${key}=$" "$ENV_FILE"; then
    # No `sed -i`: its flag differs between GNU and BSD sed. Overwriting in place
    # keeps the file's owner and mode.
    updated="$(sed "s/^${key}=\$/${key}=${value}/" "$ENV_FILE")"
    printf '%s\n' "$updated" > "$ENV_FILE"
  else
    # Never glue the new line onto a last line that lacks its newline.
    [[ -z "$(tail -c 1 "$ENV_FILE")" ]] || echo >> "$ENV_FILE"
    printf '%s=%s\n' "$key" "$value" >> "$ENV_FILE"
  fi
  echo "==> generated ${key} in ${ENV_FILE}"
}
ensure_env_secret REDIS_PASSWORD
ensure_env_secret REDIS_SIDECAR_PASSWORD
# One-time code the first Steam login must present to become the Owner of a
# panel nobody has claimed yet (/setup asks for it; read it from $ENV_FILE).
ensure_env_secret PANEL_SETUP_TOKEN

# worker-diag-flush reads the host journal as an unprivileged user through the
# host's systemd-journal group (#157); with a wrong GID it silently forwards
# nothing. A .env.stand from before that gets the host's GID once; a value
# already there is left alone.
if ! grep -qE '^JOURNAL_GID=.+' "$ENV_FILE"; then
  journal_gid="$(getent group systemd-journal | cut -d: -f3 || true)"
  [[ "$journal_gid" =~ ^[0-9]+$ ]] ||
    fatal "the host has no systemd-journal group, which worker-diag-flush reads the journal through; set JOURNAL_GID in $APP_DIR/$ENV_FILE"
  set_missing_env_value JOURNAL_GID "$journal_gid"
fi

# The least-privilege database login is required (infrastructure/docker/compose.base.yml): the
# migrator provisions it, and every service but the schema owner's connects as
# it. A .env.stand from before gets the default name and a generated password
# once; existing values are never rotated.
grep -qE '^PANEL_DB_USER=.+' "$ENV_FILE" || set_missing_env_value PANEL_DB_USER panel_app
ensure_env_secret PANEL_DB_PASSWORD

# Prints KEY's value from .env.stand, quotes stripped, or nothing.
env_value() {
  local value
  value="$(sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1)"
  printf '%s' "${value//[\"\']/}"
}

panel_gid="$(env_value PANEL_GID)"
[[ "$panel_gid" =~ ^[0-9]+$ ]] ||
  fatal "PANEL_GID in $APP_DIR/$ENV_FILE must be the numeric gid of the host's panel group (got '${panel_gid}'); infrastructure/operations/install-host-bridge.sh writes it to .env.stand on a stand checkout"
[[ "$SECRETS_DIR" =~ ^/[A-Za-z0-9._/-]+$ ]] ||
  fatal "SECRETS_DIR must be an absolute path of plain characters (got '${SECRETS_DIR}')"

# Writes one secret file: NAME's content VALUE, mode 0640, group panel. The
# files are bind-mounted into the containers as they are, so the group (not the
# owner) is what lets the unprivileged services read them. An unchanged file is
# left alone, so a running container keeps seeing the inode it mounted.
write_secret() {
  local name="$1" value="$2" target staged
  target="$SECRETS_DIR/$name"
  if [[ -z "$value" || "$value" == *$'\n'* ]]; then
    fatal "the value behind the $name secret in $APP_DIR/$ENV_FILE is empty or spans several lines"
  fi
  if [[ ! -f "$target" || "$(cat "$target")" != "$value" ]]; then
    staged="$(mktemp "$SECRETS_DIR/.$name.XXXXXX")"
    printf '%s' "$value" > "$staged"
    mv -f "$staged" "$target"
  fi
  chgrp "$panel_gid" "$target" ||
    fatal "cannot give $target to group $panel_gid: the user running the deploy must be in the panel group"
  chmod 0640 "$target"
}

# The secrets mounted by infrastructure/docker/compose.stand.yml, built from .env.stand. The
# URLs embed the passwords verbatim, as compose used to (so they are URL-safe).
for required in POSTGRES_PASSWORD APP_ENCRYPTION_KEY SESSION_SECRET; do
  [[ -n "$(env_value "$required")" ]] || fatal "$required in $APP_DIR/$ENV_FILE must be set (see .env.example)"
done
mkdir -p "$SECRETS_DIR"
chmod 0700 "$SECRETS_DIR"
db_user="$(env_value PANEL_DB_USER)"
db_password="$(env_value PANEL_DB_PASSWORD)"
postgres_password="$(env_value POSTGRES_PASSWORD)"
redis_password="$(env_value REDIS_PASSWORD)"
sidecar_password="$(env_value REDIS_SIDECAR_PASSWORD)"
write_secret database_url "postgres://${db_user}:${db_password}@postgres:5432/admin"
write_secret database_url_host "postgres://${db_user}:${db_password}@127.0.0.1:5432/admin"
write_secret database_owner_url "postgres://admin:${postgres_password}@postgres:5432/admin"
write_secret redis_url "redis://:${redis_password}@redis:6379"
write_secret redis_url_host "redis://:${redis_password}@127.0.0.1:6379"
write_secret sidecar_redis_url "redis://rnsquadjs:${sidecar_password}@127.0.0.1:6379"
write_secret app_encryption_key "$(env_value APP_ENCRYPTION_KEY)"
write_secret session_secret "$(env_value SESSION_SECRET)"
write_secret panel_db_password "$db_password"
write_secret postgres_password "$postgres_password"
write_secret redis_password "$redis_password"
write_secret redis_sidecar_password "$sidecar_password"
secrets_sha="$(
  cd "$SECRETS_DIR"
  for name in $(printf '%s\n' * | LC_ALL=C sort); do
    printf '%s\0' "$name"
    cat "$name"
  done | sha256sum | cut -d' ' -f1
)"
# Changes when the login or its password does; the migrator provisions the role
# before the services that use it are recreated.
db_role_sha="$(printf '%s:%s' "$db_user" "$db_password" | sha256sum | cut -d' ' -f1)"

# The api runs as uid 1000 (infrastructure/docker/compose.base.yml) once the host's bridge
# keeps the sidecar config tree /run/squad-panel/rnsquadjs at root:panel 0770
# across reboots, which its tmpfiles.d snippet says. A host that still has the
# older snippet (root:root 0755) would lose the api's sidecar config writes
# after a reboot, so the api stays uid 0 there until the operator re-runs
# `sudo infrastructure/operations/install-host-bridge.sh` (this deploy does not: its
# only root step is `sudo -n` for sync-bridge-inputs.sh, see sync_bridge_inputs).
api_uid=1000
if ! grep -qE '^d /run/squad-panel/rnsquadjs 0770 root panel( |$)' "$BRIDGE_TMPFILES" 2>/dev/null; then
  api_uid=0
  echo "warning: $BRIDGE_TMPFILES does not keep /run/squad-panel/rnsquadjs at root:panel 0770: the api stays uid 0 until the host runs 'sudo infrastructure/operations/install-host-bridge.sh' from this checkout" >&2
fi

# The host bridge runs the backup RPCs as root from a root-owned copy of this
# checkout's compose files, env files and restore.sh (bridge_inputs_dir), so each
# deploy refreshes it, with passwordless `sudo -n` unless it runs as root: before
# the unit check below, and again once .release.env names the new release. A
# first deploy has no .release.env yet, which the copy needs, so only the second
# runs there. Without a readable bridge unit nothing reads the copy, and a failed
# sync only warns, like the unit check.
sync_bridge_inputs() {
  local sync=("$BRIDGE_INPUTS_SYNC")
  if [[ -z "$BRIDGE_INPUTS_SYNC" ]]; then
    sync=("$(pwd -P)/infrastructure/operations/sync-bridge-inputs.sh")
    [[ "$(id -u)" -eq 0 ]] || sync=(sudo -n "${sync[@]}")
  fi
  "${sync[@]}" "$(pwd -P)" && return 0
  [[ -n "$unit_environment" ]] || { echo "warning: '${sync[*]} $(pwd -P)' failed; no readable panel-host-bridge.service uses its copy" >&2; return 0; }
  fatal "'${sync[*]} $(pwd -P)' failed: the host bridge would run its backup RPCs from stale files"
}

# The backup RPCs of the host bridge run `docker compose` against the files its
# unit names (PANEL_COMPOSE_*, written by install-host-bridge.sh). If the unit
# points anywhere else than this deploy, a manual backup fails at the moment it
# is needed, so the deploy refuses to go on. A unit that cannot be read (no
# systemd here, bridge not installed) only warns.
bridge_unit_environment() {
  if [[ -n "$BRIDGE_UNIT_ENV" ]]; then
    cat "$BRIDGE_UNIT_ENV" 2>/dev/null || true
    return 0
  fi
  systemctl show panel-host-bridge -p Environment 2>/dev/null || true
}

# Prints the last value the unit environment gives KEY, or nothing. systemd
# quotes an assignment that contains a space ("KEY=a b"), so that form is read first.
bridge_unit_value() {
  printf '%s\n' "$unit_environment" | sed -nE "s/.*\"$1=([^\"]*)\".*/\1/p; t; s/.*[ =]$1=([^ ]*).*/\1/p" | tail -n 1
}

unit_environment="$(bridge_unit_environment)"
[[ ! -f "$RELEASE_FILE" ]] || sync_bridge_inputs
if [[ -z "$unit_environment" ]]; then
  echo "warning: cannot read the environment of panel-host-bridge.service: not checking where its backup RPCs point" >&2
else
  expected_dir="$bridge_inputs_dir"
  unit_dir="$(bridge_unit_value PANEL_COMPOSE_DIR)"
  unit_file="$(bridge_unit_value PANEL_COMPOSE_FILE)"
  unit_env_files="$(bridge_unit_value PANEL_COMPOSE_ENV_FILES)"
  expected_env_files="$ENV_FILE,$RELEASE_FILE"
  if [[ "$unit_dir" != "$expected_dir" || "$unit_file" != "$COMPOSE_FILE" || "$unit_env_files" != "$expected_env_files" ]]; then
    fatal "panel-host-bridge.service points its backup RPCs at PANEL_COMPOSE_DIR='${unit_dir}' PANEL_COMPOSE_FILE='${unit_file}' PANEL_COMPOSE_ENV_FILES='${unit_env_files}', but this deploy uses '${expected_dir}' '${COMPOSE_FILE}' '${expected_env_files}'; run 'sudo infrastructure/operations/install-host-bridge.sh' from this checkout (it picks the stand files when .env is absent)"
  fi
fi

# Prints KEY's value from a release file, or nothing. The files are data this
# script writes, so they are read rather than sourced.
release_value() {
  [[ -f "$1" ]] || return 0
  sed -n "s/^$2=//p" "$1" | tail -n 1
}

# /health reports the commit that introduced the running api image. A release
# that keeps the api image keeps that version, so the api is not recreated just
# to report a new SHA; a rollback gets back the version recorded with its image.
app_version="$RELEASE_SHA"
for file in "$RELEASE_FILE" "$PREVIOUS_FILE"; do
  if [[ "$(release_value "$file" API_IMAGE)" == "$API_IMAGE" ]]; then
    recorded="$(release_value "$file" APP_VERSION)"
    app_version="${recorded:-$RELEASE_SHA}"
    break
  fi
done

migrations_sha="$(
  cd packages/db/drizzle
  find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -d' ' -f1
)"
caddyfile_sha="$(sha256sum < "$CADDYFILE" | cut -d' ' -f1)"
# Compose recreates a service whose configuration changed on its own, but the
# early exit below must not skip an edited compose file or .env.stand.
compose_config_sha="$(cat "$COMPOSE_FILE" "$COMPOSE_BASE_FILE" "$ENV_FILE" | sha256sum | cut -d' ' -f1)"

trap 'rm -f "$NEXT_FILE"' EXIT
{
  echo "# Release running on the stand host, written by infrastructure/operations/deploy-stand.sh. Compose reads it after .env.stand."
  echo "RELEASE_SHA=$RELEASE_SHA"
  echo "APP_VERSION=$app_version"
  for key in "${IMAGE_KEYS[@]}"; do echo "$key=${!key}"; done
  echo "CADDYFILE_SHA=$caddyfile_sha"
  echo "MIGRATIONS_SHA=$migrations_sha"
  echo "COMPOSE_CONFIG_SHA=$compose_config_sha"
  echo "PANEL_SECRETS_DIR=$SECRETS_DIR"
  echo "SECRETS_SHA=$secrets_sha"
  echo "DB_ROLE_SHA=$db_role_sha"
  echo "API_UID=$api_uid"
} > "$NEXT_FILE"

if [[ -f "$RELEASE_FILE" ]] &&
  cmp -s <(grep -v '^RELEASE_SHA=' "$RELEASE_FILE") <(grep -v '^RELEASE_SHA=' "$NEXT_FILE"); then
  mv -f "$NEXT_FILE" "$RELEASE_FILE"
  sync_bridge_inputs
  echo "==> ${RELEASE_SHA} changes no image and no configuration: nothing to do (APP_VERSION=${app_version})"
  exit 0
fi

# Every compose call reads .env.stand and then the release file. Compose merges
# several --env-file flags only since 2.17; an older one silently reads just
# the last file and would recreate every service without the .env.stand
# secrets, so refuse before touching anything.
compose_version="$(docker compose version --short 2>/dev/null || true)"
compose_version="${compose_version#v}"
if [[ ! "$compose_version" =~ ^([0-9]+)\.([0-9]+) ]] ||
  ((BASH_REMATCH[1] < 2 || (BASH_REMATCH[1] == 2 && BASH_REMATCH[2] < 17))); then
  fatal "Docker Compose 2.17+ is required to merge $ENV_FILE and $RELEASE_FILE (found '${compose_version:-none}')"
fi

# infrastructure/docker/compose.stand.yml sets `start_interval` on the api and web
# healthchecks, which an engine older than 25 makes Compose refuse for the
# whole file.
engine_version="$(docker version --format '{{.Server.Version}}' 2>/dev/null || true)"
if [[ ! "$engine_version" =~ ^([0-9]+)\. ]] || ((BASH_REMATCH[1] < 25)); then
  fatal "Docker Engine 25+ is required for the healthchecks' start_interval (found '${engine_version:-none}')"
fi

compose() {
  docker compose --env-file "$ENV_FILE" --env-file "$NEXT_FILE" -f "$COMPOSE_FILE" ${compose_profiles[@]+"${compose_profiles[@]}"} "$@"
}

# Is KEY different in the release being deployed? Everything is, on a host
# that has no release recorded yet.
changed() {
  [[ "$(release_value "$RELEASE_FILE" "$1")" != "$(release_value "$NEXT_FILE" "$1")" ]]
}

# Services whose healthcheck reports on data rather than on the container: the
# backup service is unhealthy while its last snapshot is too old, which a
# deploy cannot fix, so it only has to be running (and is reported below).
ADVISORY_HEALTH_SERVICES=(backup)

# Waits until every SERVICE is running and, if it has a healthcheck, healthy
# (only running, for ADVISORY_HEALTH_SERVICES).
wait_until_ready() {
  local attempt status service state pending=""
  # Polled twice a second, so a service that turns healthy is noticed within
  # 0.5 s; HEALTH_TIMEOUT stays in seconds.
  for ((attempt = 1; attempt <= HEALTH_TIMEOUT * 2; attempt++)); do
    status="$(compose ps --format '{{.Service}} {{.State}} {{.Health}}' 2>/dev/null || true)"
    pending=""
    for service in "$@"; do
      state="$(awk -v service="$service" '$1 == service { print $2 "/" $3; exit }' <<<"$status")"
      if [[ "$state" == running/* && " ${ADVISORY_HEALTH_SERVICES[*]} " == *" $service "* ]]; then
        continue
      fi
      if [[ "$state" != running/healthy && "$state" != running/ ]]; then
        pending+=" ${service}(${state:-missing})"
      fi
    done
    if [[ -z "$pending" ]]; then
      return 0
    fi
    sleep 0.5
  done
  echo "fatal: not ready after ${HEALTH_TIMEOUT}s:${pending}" >&2
  return 1
}

# Waits until the api answers /ready (Postgres and Redis reachable; a down
# bridge still passes). The api's docker healthcheck is liveness only, so
# "healthy" alone would let a release that cannot reach its database through.
wait_until_api_ready() {
  local attempt
  for ((attempt = 1; attempt <= HEALTH_TIMEOUT; attempt++)); do
    if compose exec -T api wget -qO- http://localhost:3000/ready >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  echo "fatal: api /ready still failing after ${HEALTH_TIMEOUT}s" >&2
  return 1
}

for i in "${!IMAGE_KEYS[@]}"; do
  key="${IMAGE_KEYS[$i]}"
  changed "$key" || continue
  docker image inspect "${!key}" >/dev/null 2>&1 ||
    fatal "${IMAGE_NAMES[$i]} image ${!key} is not on this host; redeploy the commit with deploy.yml, which builds it"
  echo "==> ${IMAGE_NAMES[$i]}: ${!key}"
done

# infrastructure/docker/compose.stand.yml hands the secrets over as NAME_FILE variables. An
# image reads them itself (the panel.secret-files label), or, if it is from the release before
# that, through the load-secrets entrypoint that exported them (a rollback to that release keeps
# this compose file). Anything older would start without a database URL and crash every service,
# so refuse it here.
for key in API_IMAGE WORKERS_IMAGE; do
  secret_support="$(docker image inspect --format '{{index .Config.Labels "panel.secret-files"}} {{json .Config.Entrypoint}}' "${!key}" 2>/dev/null || true)"
  [[ "$secret_support" == true* || "$secret_support" == *load-secrets* ]] ||
    fatal "${!key} cannot read the stand's Docker secret files, which infrastructure/docker/compose.stand.yml needs; redeploy the older commit with 'gh workflow run deploy.yml --ref dev -f sha=<sha>' (it brings that commit's own compose file) instead of rolling back to it here"
done

# The two one-shots also run on every `up` (the api waits for them); running
# them here first means a failure stops the deploy before any container is
# replaced. The first run on a large media tree takes a while, later ones touch
# only what is off.
echo "==> Preparing the media volume and the rnsquadjs config tree for the unprivileged api"
for one_shot in "${ONE_SHOT_SERVICES[@]}"; do
  compose run --rm --no-deps -T "$one_shot" ||
    fatal "$one_shot failed; no container was recreated (docker compose logs $one_shot names the path)"
done

if changed MIGRATIONS_SHA || changed DB_ROLE_SHA; then
  echo "==> packages/db/drizzle or the database login changed: backing up the database before migrating"
  compose up -d postgres
  wait_until_ready postgres
  mkdir -p "$BACKUP_DIR"
  backup="$BACKUP_DIR/panel-$(date -u +%Y%m%dT%H%M%SZ)-${RELEASE_SHA:0:12}.dump"
  # A dump holds every row, sessions and encrypted secrets included: only the
  # deploy account may read it, whatever the umask of the SSH session.
  if ! (umask 077 && compose exec -T postgres pg_dump -U admin -d admin -Fc > "$backup.partial") ||
    [[ ! -s "$backup.partial" ]]; then
    rm -f "$backup.partial"
    fatal "database backup failed; nothing was migrated or recreated"
  fi
  mv -f "$backup.partial" "$backup"
  echo "==> Backup written to $backup"
  # The timestamp leads the name, so glob order is age order.
  set -- "$BACKUP_DIR"/panel-*.dump
  while (($# > KEPT_BACKUPS)); do
    rm -f -- "$1"
    shift
  done
  echo "==> Running migrations"
  if ! compose run --rm -T -e MIGRATE_LOCK_TIMEOUT_MS="$MIGRATE_LOCK_TIMEOUT_MS" migrator; then
    fatal "migrations failed; no app container was recreated (backup: $backup)"
  fi
fi

# Service and container ID of every container, before and after `up`: a
# service whose ID changed (or that is new) was recreated.
containers() {
  compose ps -a --format '{{.Service}} {{.ID}}' 2>/dev/null | LC_ALL=C sort || true
}
before="$(containers)"
echo "==> Starting ${RELEASE_SHA}"
compose up -d --remove-orphans
after="$(containers)"
# One-shot services exit once done, so they never turn running/healthy:
# `up` has already waited for their successful exit (the services that depend
# on them require it, and a failure fails `up`), and they are left out here.
recreated="$(
  LC_ALL=C comm -13 <(printf '%s\n' "$before") <(printf '%s\n' "$after") |
    awk -v one_shot=" ${ONE_SHOT_SERVICES[*]} " 'NF && index(one_shot, " " $1 " ") == 0 { print $1 }' |
    LC_ALL=C sort -u | tr '\n' ' '
)"
recreated="${recreated% }"

if [[ -n "$recreated" ]]; then
  echo "==> Recreated: ${recreated}; waiting for them to be ready"
  # Word splitting is intended: service names contain no spaces.
  # shellcheck disable=SC2086
  wait_until_ready $recreated
  if [[ " $recreated " == *" api "* ]]; then
    wait_until_api_ready
  fi
else
  echo "==> Every container already matched the release"
fi

echo "==> Local health probe (through Caddy on 443)"
# Caddy serves TLS only for the APP_DOMAIN SNI (DNS-01 cert), so probe
# 127.0.0.1 with the real host name via --resolve instead of https://localhost.
# The certificate comes from a public CA, so the probe verifies it (no -k):
# whatever answers on 127.0.0.1:443 must present a valid certificate for
# APP_DOMAIN, not just speak TLS.
#
# Retry rather than probe once: a recreated caddy needs a moment to bind 443
# and finish its TLS handshake, and a recreated api is only routed again after
# Caddy's next active health check. A single-shot probe raced exactly that —
# run 31948383567 failed with curl exit 35 140 ms after caddy started, while
# the stack was healthy. The probe also insists on the recorded APP_VERSION, so
# an api that silently kept the old container cannot pass for the new release.
probe_status=0
body=""
for _ in $(seq 1 20); do
  probe_status=0
  body="$(curl -fs --resolve "${app_domain}:443:127.0.0.1" "https://${app_domain}/health" \
    --max-time 10)" || probe_status=$?
  if [[ "$probe_status" -eq 0 ]]; then
    [[ "$body" == *"\"version\":\"${app_version}\""* ]] && break
    probe_status=1
  fi
  sleep 2
done
if [[ "$probe_status" -ne 0 ]]; then
  echo "fatal: health probe through Caddy failed after 20 attempts (curl exit $probe_status, expected version ${app_version}, last response: ${body:-none})" >&2
  exit "$probe_status"
fi
echo "caddy->api /health: version ${app_version}"

echo "==> Container status"
compose ps

if ((${#compose_profiles[@]})); then
  backup_state="$(compose ps --format '{{.Service}} {{.State}} {{.Health}}' 2>/dev/null |
    awk '$1 == "backup" { print $2 "/" $3; exit }' || true)"
  if [[ "$backup_state" != running/healthy && "$backup_state" != running/starting ]]; then
    echo "warning: the backup service is ${backup_state:-missing}: no recent snapshot, or the last integrity check failed (docker inspect --format '{{json .State.Health}}' of the backup container shows why, BACKUP_STALE or BACKUP_CHECK_FAILED)" >&2
  fi
fi

echo "==> Recording release ${RELEASE_SHA}"
# A failed deploy never gets here: .release.env keeps the last good release,
# and the next deploy compares against it and redoes whatever is missing.
if [[ -f "$RELEASE_FILE" ]]; then
  mv -f "$RELEASE_FILE" "$PREVIOUS_FILE"
fi
mv -f "$NEXT_FILE" "$RELEASE_FILE"
sync_bridge_inputs

echo "==> Removing panel images other than the running and the previous release"
# A rollback further back redeploys that commit through deploy.yml, which
# rebuilds it from the layer cache. `docker image rm` refuses images a container still uses, so a failure here is harmless.
keep_ids=" "
for file in "$RELEASE_FILE" "$PREVIOUS_FILE"; do
  for key in "${IMAGE_KEYS[@]}"; do
    reference="$(release_value "$file" "$key")"
    [[ -n "$reference" ]] || continue
    id="$(docker image inspect --format '{{.Id}}' "$reference" 2>/dev/null || true)"
    if [[ -n "$id" ]]; then
      keep_ids+="$id "
    fi
  done
done
for key in "${IMAGE_KEYS[@]}"; do
  reference="${!key}"
  repository="${reference%@*}"
  repository="${repository%:*}"
  { docker image ls --quiet --no-trunc "$repository" 2>/dev/null || true; } | LC_ALL=C sort -u |
    while IFS= read -r id; do
      [[ "$keep_ids" == *" $id "* ]] || docker image rm "$id" >/dev/null 2>&1 || true
    done
done

echo "==> ${RELEASE_SHA} is live on https://${app_domain}/ (APP_VERSION=${app_version}; recreated: ${recreated:-none})"
