#!/usr/bin/env bash
# Starts (or reuses) a throwaway Postgres and Redis for the current worktree,
# migrates the schema and prints the exports that point the DB-backed suites at
# them:
#
#   eval "$(bash scripts/throwaway-test-db.sh <prefix>)"
#
# The containers are named pg-<prefix>-<slug> and rd-<prefix>-<slug>, where
# <slug> is the worktree's directory name. They are capped in memory like
# docs/development/local-test-setup.md prescribes (runner-maintenance stops them
# after 2 idle hours and caps any that lack a limit) and reused between runs; a
# stopped one is started again, and since the data lives in tmpfs the migration
# runs every time. Used by the pre-push checklist (prefix `prepush`) and by
# scripts/remediation/verify-task.ts (prefix `verify-<pid>-<6 hex>`, one pair per run,
# removed by verify-task when its gates are done).
#
# stdout carries only the four `export` lines; progress and warnings go to
# stderr. APP_ENCRYPTION_KEY is left to the caller.
# Exit status: 0 ready, 2 Docker unavailable or a container did not start or
# become ready, 3 the migration failed.
set -u

prefix="${1:?usage: throwaway-test-db.sh <prefix>}"
warn() { printf '! %s\n' "$*" >&2; }

docker ps >/dev/null 2>&1 || { warn "Docker is not available"; exit 2; }
slug="$(basename "$PWD" | tr -c 'a-zA-Z0-9_.\n-' '-' | cut -c1-40)"
pg="pg-$prefix-$slug"
rd="rd-$prefix-$slug"
tries=0
echo "… provisioning throwaway $pg and $rd" >&2
if ! docker start "$pg" >/dev/null 2>&1; then
  docker rm -f "$pg" >/dev/null 2>&1
  docker run -d --name "$pg" --memory 3g --memory-swap 3g -e POSTGRES_PASSWORD=test -e POSTGRES_USER=admin \
    -e POSTGRES_DB=admin -p 127.0.0.1::5432 --tmpfs /var/lib/postgresql:rw,size=2g postgres:18 \
    -c fsync=off -c synchronous_commit=off -c full_page_writes=off -c max_connections=400 >/dev/null ||
    { warn "could not start $pg"; exit 2; }
fi
if ! docker start "$rd" >/dev/null 2>&1; then
  docker rm -f "$rd" >/dev/null 2>&1
  docker run -d --name "$rd" --memory 256m -p 127.0.0.1::6379 redis:8-alpine >/dev/null ||
    { warn "could not start $rd"; exit 2; }
fi
until docker exec "$pg" pg_isready -U admin -d admin >/dev/null 2>&1; do
  tries=$((tries + 1))
  [ "$tries" -le 60 ] || { warn "$pg did not become ready in 60 s"; exit 2; }
  sleep 1
done
pg_port="$(docker port "$pg" 5432/tcp | head -n1 | sed 's/.*://')"
rd_port="$(docker port "$rd" 6379/tcp | head -n1 | sed 's/.*://')"
database_url="postgres://admin:test@127.0.0.1:${pg_port}/admin"
redis_url="redis://127.0.0.1:${rd_port}/8"
DATABASE_URL="$database_url" TEST_DATABASE_URL="$database_url" TEST_REDIS_URL="$redis_url" REDIS_URL="$redis_url" \
  pnpm --filter @squad/db migrate >/dev/null 2>&1 || { echo "migration failed against $pg" >&2; exit 3; }
printf 'export DATABASE_URL=%s\n' "$database_url"
printf 'export TEST_DATABASE_URL=%s\n' "$database_url"
printf 'export TEST_REDIS_URL=%s\n' "$redis_url"
printf 'export REDIS_URL=%s\n' "$redis_url"
