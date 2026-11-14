#!/usr/bin/env bash
# provision-secrets.sh CHECKOUT — makes the Docker secret files of an install from the secret
# values in CHECKOUT/.env and records where they are: PANEL_SECRETS_DIR (default
# ${DATA_DIR}/secrets) and SECRETS_SHA (the hash of the files) in .env, which the compose file
# of the install reads. Run by bootstrap.sh; run it again, then `docker compose up -d`, after
# changing a secret in .env: only the services that mount a changed secret are recreated.
#
# An .env from before the Docker secrets has no PANEL_SECRETS_DIR. It is copied to
# .env.bak.<timestamp>-docker-secrets first (the output names the copy and the rollback), then
# the files are made from its values: nothing is rotated, and the values stay in .env, which the
# backup service and restore.sh read. Idempotent: an unchanged file is left alone.
set -euo pipefail

die() {
  printf 'provision-secrets: %s\n' "$*" >&2
  exit 1
}

[[ $# -eq 1 && -d "$1" ]] || die "usage: provision-secrets.sh CHECKOUT"
checkout="$(cd "$1" && pwd -P)"
env_file="$checkout/.env"
[[ -f "$env_file" ]] || die "$env_file is missing"

# Prints KEY's value from .env, or nothing.
env_value() { sed -n "s/^$1=//p" "$env_file" | tail -n 1; }

# Sets KEY=VALUE in .env, replacing the line or appending one. VALUE is a path or a hash.
set_env_key() {
  if grep -qE "^$1=" "$env_file"; then
    sed -i "s|^$1=.*|$1=$2|" "$env_file"
  else
    printf '%s=%s\n' "$1" "$2" >> "$env_file"
  fi
}

if [[ -z "$(env_value PANEL_SECRETS_DIR)" ]]; then
  backup="$env_file.bak.$(date +%Y%m%d-%H%M%S)-docker-secrets"
  cp -p "$env_file" "$backup"
  echo "saved the old .env as $backup"
  echo "rollback: cp -p $backup $env_file, check out the previous release, docker compose up -d --build"
  [[ -n "$(env_value DATA_DIR)" ]] || die "DATA_DIR in $env_file must be set"
  set_env_key PANEL_SECRETS_DIR "$(env_value DATA_DIR)/secrets"
fi

secrets_dir="$(env_value PANEL_SECRETS_DIR)"
secrets_sha="$("$checkout/infrastructure/operations/write-secrets.sh" "$env_file" "$secrets_dir" \
  "$(env_value POSTGRES_HOST_PORT)" "$(env_value REDIS_HOST_PORT)")"
set_env_key SECRETS_SHA "$secrets_sha"
echo "Docker secrets written to $secrets_dir"
