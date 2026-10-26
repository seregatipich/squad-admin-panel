#!/bin/sh
# Entrypoint of the api and worker images: exports a secret from a file when
# the matching NAME_FILE variable points at one, then execs the command.
#
# The stand (infrastructure/docker/compose.stand.yml) mounts each secret as a Docker secret
# under /run/secrets and sets NAME_FILE instead of NAME, so the value never
# appears in `docker inspect`, `docker compose config` or the compose
# environment. A deployment that sets NAME directly (an install, a process run
# by hand) is untouched: with no NAME_FILE this script only execs.
#
# Only the variables listed below are read from files, so an unrelated *_FILE
# variable of an application is never interpreted. Setting both NAME and
# NAME_FILE is refused rather than guessing which one wins. A trailing newline
# in the file is dropped (command substitution), like the official postgres and
# redis images do for their *_FILE variables.
#
# Exit codes: 64 NAME and NAME_FILE are both set, 66 NAME_FILE is not readable.
set -eu

for name in DATABASE_URL REDIS_URL SIDECAR_REDIS_URL APP_ENCRYPTION_KEY SESSION_SECRET PANEL_DB_PASSWORD; do
  eval "file=\${${name}_FILE:-}"
  [ -n "$file" ] || continue
  eval "current=\${${name}:-}"
  if [ -n "$current" ]; then
    echo "load-secrets: ${name} and ${name}_FILE are both set; set only one" >&2
    exit 64
  fi
  if [ ! -r "$file" ]; then
    echo "load-secrets: ${name}_FILE=${file} is not a readable file" >&2
    exit 66
  fi
  value="$(cat "$file")"
  export "${name}=${value}"
  unset "${name}_FILE"
done

exec "$@"
