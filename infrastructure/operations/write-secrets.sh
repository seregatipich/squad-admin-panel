#!/usr/bin/env bash
# write-secrets.sh ENV_FILE SECRETS_DIR [POSTGRES_PORT REDIS_PORT] — writes the Docker secret
# files of infrastructure/docker/compose.base.yml from the secret values in ENV_FILE and prints
# the hash of all the files (SECRETS_SHA) on stdout.
#
# One mechanism for both deployments: bootstrap.sh calls it for an install (.env) and
# infrastructure/operations/deploy-stand.sh for the stand (.env.stand). The compose files mount
# the files under /run/secrets and name them with NAME_FILE variables, so no value is part of the
# rendered compose environment, `docker inspect` or a process environment.
#
# ENV_FILE must hold POSTGRES_PASSWORD, APP_ENCRYPTION_KEY, SESSION_SECRET, PANEL_DB_USER,
# PANEL_DB_PASSWORD, REDIS_PASSWORD, REDIS_SIDECAR_PASSWORD and the numeric PANEL_GID of the
# host's panel group. SECRETS_DIR is an absolute path of plain characters; it is created mode
# 0700. Each file is mode 0640 and group PANEL_GID: Docker bind-mounts it as it is, so the group
# (not the owner) is what lets the unprivileged services read it. An unchanged file is left
# alone, so a running container keeps seeing the inode it mounted. The URLs embed the passwords
# verbatim, so the passwords must be URL-safe (hex). POSTGRES_PORT and REDIS_PORT (default 5432
# and 6379) are the host-loopback ports worker-rcon and the rnsquadjs sidecars reach the
# databases on; the stand always uses the defaults.
set -euo pipefail

fatal() {
  echo "fatal: $*" >&2
  exit 1
}

[[ $# -ge 2 && $# -le 4 ]] || fatal "usage: write-secrets.sh ENV_FILE SECRETS_DIR [POSTGRES_PORT REDIS_PORT]"
env_file="$1"
secrets_dir="$2"
postgres_port="${3:-5432}"
redis_port="${4:-6379}"

[[ -f "$env_file" ]] || fatal "$env_file is missing"
[[ "$secrets_dir" =~ ^/[A-Za-z0-9._/-]+$ ]] ||
  fatal "SECRETS_DIR must be an absolute path of plain characters (got '${secrets_dir}')"

# Prints KEY's value from ENV_FILE, quotes stripped, or nothing.
env_value() {
  local value
  value="$(sed -n "s/^$1=//p" "$env_file" | tail -n 1)"
  printf '%s' "${value//[\"\']/}"
}

panel_gid="$(env_value PANEL_GID)"
[[ "$panel_gid" =~ ^[0-9]+$ ]] ||
  fatal "PANEL_GID in $env_file must be the numeric gid of the host's panel group (got '${panel_gid}'); infrastructure/operations/install-host-bridge.sh writes it"
for required in POSTGRES_PASSWORD APP_ENCRYPTION_KEY SESSION_SECRET PANEL_DB_USER PANEL_DB_PASSWORD REDIS_PASSWORD REDIS_SIDECAR_PASSWORD; do
  [[ -n "$(env_value "$required")" ]] || fatal "$required in $env_file must be set (see .env.example)"
done

# Writes one secret file: NAME's content VALUE.
write_secret() {
  local name="$1" value="$2" target staged
  target="$secrets_dir/$name"
  if [[ -z "$value" || "$value" == *$'\n'* ]]; then
    fatal "the value behind the $name secret in $env_file is empty or spans several lines"
  fi
  if [[ ! -f "$target" || "$(cat "$target")" != "$value" ]]; then
    staged="$(mktemp "$secrets_dir/.$name.XXXXXX")"
    printf '%s' "$value" > "$staged"
    mv -f "$staged" "$target"
  fi
  chgrp "$panel_gid" "$target" ||
    fatal "cannot give $target to group $panel_gid: the user running this must be in the panel group"
  chmod 0640 "$target"
}

mkdir -p "$secrets_dir"
chmod 0700 "$secrets_dir"
db_user="$(env_value PANEL_DB_USER)"
db_password="$(env_value PANEL_DB_PASSWORD)"
postgres_password="$(env_value POSTGRES_PASSWORD)"
redis_password="$(env_value REDIS_PASSWORD)"
sidecar_password="$(env_value REDIS_SIDECAR_PASSWORD)"
write_secret database_url "postgres://${db_user}:${db_password}@postgres:5432/admin"
write_secret database_url_host "postgres://${db_user}:${db_password}@127.0.0.1:${postgres_port}/admin"
write_secret database_owner_url "postgres://admin:${postgres_password}@postgres:5432/admin"
write_secret redis_url "redis://:${redis_password}@redis:6379"
write_secret redis_url_host "redis://:${redis_password}@127.0.0.1:${redis_port}"
write_secret sidecar_redis_url "redis://rnsquadjs:${sidecar_password}@127.0.0.1:${redis_port}"
write_secret app_encryption_key "$(env_value APP_ENCRYPTION_KEY)"
write_secret session_secret "$(env_value SESSION_SECRET)"
write_secret panel_db_password "$db_password"
write_secret postgres_password "$postgres_password"
write_secret redis_password "$redis_password"
write_secret redis_sidecar_password "$sidecar_password"

cd "$secrets_dir"
for name in $(printf '%s\n' * | LC_ALL=C sort); do
  printf '%s\0' "$name"
  cat "$name"
done | sha256sum | cut -d' ' -f1
