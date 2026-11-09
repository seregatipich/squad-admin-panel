#!/usr/bin/env bash
# test-backup-restore.sh — end-to-end proof of the INFRA-8 backup/restore mechanism.
#
# Runs entirely on `docker` (the only tool the CI `docker` job has). It exercises
# the EXACT dump commands the infrastructure/docker/compose.yml backup service runs in its
# PRE_COMMANDS, backs them up with restic, simulates `docker compose down -v` by
# destroying the databases, then restores from the latest snapshot into a fresh
# Postgres + Redis and asserts the seeded data survived. It then runs the
# image's own scheduled backup script with the backup service's rendered
# environment, mounts and healthcheck: a failed run releases its lock and keeps
# the last good dump, an overlapping run is skipped, a stale snapshot turns the
# healthcheck unhealthy, and server config directories restore from a snapshot
# (#208). Needs node to read the rendered compose JSON. Prints PASS/FAIL and
# exits non-zero on any mismatch. All containers (and their anonymous volumes),
# the network, and the temp dir are removed on exit — `docker rm -fv`, not
# `-f` alone, since postgres/redis declare a VOLUME for their data dir and a
# bare `-f` orphans it. The script asserts this itself (see the two
# "leaked its anonymous volume" checks below) after a prior run silently
# leaked ~7.5 GB on the former persistent verification runner. The run-scoped
# toolbox image is removed by the same EXIT trap.
#
# Usage: bash scripts/test-backup-restore.sh

set -Eeuo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO"

SFX="infra8-$$-$RANDOM"
NET="net-${SFX}"
PG1="pg1-${SFX}"; PG2="pg2-${SFX}"
RD1="rd1-${SFX}"; RD2="rd2-${SFX}"
BK="bk-${SFX}"
TOOL_IMG="squad-panel/restic:citest-${SFX}"
PG_IMG="postgres:18-alpine"
RD_IMG="redis:8-alpine"
# Same shape as the stack: Redis requires a password (#32, #97) and redis-cli reads it from
# REDISCLI_AUTH, as in the compose redis/backup services and infrastructure/operations/restore.sh.
REDIS_PW="citest-$RANDOM$RANDOM"
TMP="$(mktemp -d)"

CANARY_TABLE="canary"
CANARY_VALUE="INFRA8-postgres-$RANDOM"
REDIS_KEY="infra8:canary"
REDIS_VALUE="INFRA8-redis-$RANDOM"
# LOG-3 (#51): a rotated log the bridge stages under backup-dump/log-archive/
# before the retention sweep deletes it. The staging tree is part of
# RESTIC_BACKUP_SOURCES=/data, so a snapshot must carry it through a restore.
LOG3_SERVER_ID="019dbaa5-1234-7abc-8def-0123456789ab"
LOG3_LOG_NAME="SquadGame-2026.06.26-12.00.00.log"
LOG3_VALUE="LOG3-archived-log-$RANDOM"

C_RED=$'\e[31m'; C_GREEN=$'\e[32m'; C_CYAN=$'\e[36m'; C_BOLD=$'\e[1m'; C_RST=$'\e[0m'
step() { printf '%b==>%b %s\n' "${C_CYAN}${C_BOLD}" "${C_RST}" "$1"; }
ok() { printf '  %b✓%b %s\n' "${C_GREEN}" "${C_RST}" "$1"; }
fail() { printf '\n%bFAIL:%b %s\n' "${C_RED}${C_BOLD}" "${C_RST}" "$1" >&2; exit 1; }

cleanup() {
  local code=$?
  docker rm -fv "$PG1" "$PG2" "$RD1" "$RD2" "$BK" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  # The containers write root-owned directories into $TMP (the dumps, the
  # restic repositories, the scheduled run's 0700 staging tree) that the
  # runner's user cannot delete; empty it as root through the image first.
  docker run --rm --entrypoint /bin/sh -v "$TMP:/scratch" "$TOOL_IMG" \
    -c 'rm -rf /scratch/* /scratch/.[!.]*' >/dev/null 2>&1 || true
  docker image rm --force "$TOOL_IMG" >/dev/null 2>&1 || true
  rm -rf "$TMP" >/dev/null 2>&1 || true
  return "$code"
}
trap cleanup EXIT

command -v docker >/dev/null 2>&1 || fail "docker is not installed / not on PATH"

# Shared, world-writable staging so the restic (root) and redis (uid 999)
# containers can both write into it.
mkdir -p "$TMP/dump" "$TMP/repo" "$TMP/restore" "$TMP/redis-restore"
chmod -R 0777 "$TMP"

# Toolbox = the image we ship. It carries restic, pg_dump/pg_restore/psql, and
# redis-cli. Override the resticker entrypoint so we can run ad-hoc commands.
tool() {
  docker run --rm --network "$NET" --entrypoint /bin/sh \
    -e RESTIC_REPOSITORY=/repo -e RESTIC_PASSWORD=citest -e REDISCLI_AUTH="$REDIS_PW" \
    -e POSTGRES_PASSWORD=admin -e PGPASSWORD=admin \
    -v "$TMP/dump:/data" -v "$TMP/repo:/repo" -v "$TMP/restore:/restore" \
    "$TOOL_IMG" -c "$1"
}

# The official postgres image applies its init scripts against a TEMPORARY
# server, then shuts it down and starts the real one. That temporary server is
# launched with `listen_addresses=''` — it answers on the Unix socket ONLY. A
# socket-based `pg_isready` can therefore succeed against it, and the socket
# then disappears during the handover, so the very next psql dies with
# "No such file or directory" (#291).
#
# Gate on a TCP query instead: only the real server ever listens on TCP, so the
# temporary one cannot satisfy this. The consecutive-success requirement is a
# second belt — a single sample can never span a handover.
PG_READY_ATTEMPTS=${PG_READY_ATTEMPTS:-120}
PG_READY_STREAK=${PG_READY_STREAK:-3}
wait_pg() {
  streak=0
  for _ in $(seq 1 "$PG_READY_ATTEMPTS"); do
    if docker exec -e PGPASSWORD=admin "$1" \
      psql -U admin -d admin -h 127.0.0.1 -tAc 'select 1' >/dev/null 2>&1; then
      streak=$((streak + 1))
      [ "$streak" -ge "$PG_READY_STREAK" ] && return 0
    else
      streak=0
    fi
    sleep 1
  done
  fail "postgres container $1 never became stably ready over TCP"
}
wait_redis() {
  for _ in $(seq 1 60); do
    [ "$(docker exec -e REDISCLI_AUTH="$REDIS_PW" "$1" redis-cli ping 2>/dev/null)" = "PONG" ] && return 0
    sleep 1
  done
  fail "redis container $1 never answered PING"
}

# ── build the backup image ──────────────────────────────────────────────────
step "Building the restic backup image (infrastructure/docker/restic.Dockerfile)"
if [ -n "${CI_BUILDX_BUILDER:-}" ]; then
  docker buildx build --builder "$CI_BUILDX_BUILDER" --load \
    -f infrastructure/docker/restic.Dockerfile -t "$TOOL_IMG" . >/dev/null || fail "image build failed"
else
  docker build -f infrastructure/docker/restic.Dockerfile -t "$TOOL_IMG" . >/dev/null || fail "image build failed"
fi
ok "image $TOOL_IMG built"

step "Creating isolated network"
docker network create "$NET" >/dev/null
ok "network $NET"

# ── stand up + seed the source databases ────────────────────────────────────
step "Starting source Postgres + Redis and seeding known data"
docker run -d --name "$PG1" --network "$NET" --network-alias postgres \
  -e POSTGRES_USER=admin -e POSTGRES_PASSWORD=admin -e POSTGRES_DB=admin "$PG_IMG" >/dev/null
docker run -d --name "$RD1" --network "$NET" --network-alias redis \
  "$RD_IMG" redis-server --appendonly yes --save 60 1000 --requirepass "$REDIS_PW" >/dev/null
# Neither container is given an explicit -v, so Postgres gets an anonymous volume
# for its image's declared VOLUME (/var/lib/postgresql/data). Captured here so
# the removals below can assert it didn't leak. The Redis 8 image declares no
# VOLUME, so there is nothing to capture for it.
PG1_VOL="$(docker inspect "$PG1" --format '{{(index .Mounts 0).Name}}')"
wait_pg "$PG1"; wait_redis "$RD1"

docker exec "$PG1" psql -U admin -d admin -v ON_ERROR_STOP=1 \
  -c "CREATE TABLE ${CANARY_TABLE} (id int primary key, note text);" \
  -c "INSERT INTO ${CANARY_TABLE} VALUES (1, '${CANARY_VALUE}');" >/dev/null \
  || fail "seeding postgres failed"
docker exec -e REDISCLI_AUTH="$REDIS_PW" "$RD1" redis-cli set "$REDIS_KEY" "$REDIS_VALUE" >/dev/null || fail "seeding redis failed"
ok "seeded postgres row and redis key"

# ── run the EXACT compose PRE_COMMANDS, then restic backup ──────────────────
step "Producing logical dumps (same commands as compose PRE_COMMANDS)"
tool 'mkdir -p /data/postgres /data/redis
PGPASSWORD=$POSTGRES_PASSWORD pg_dump -h postgres -U admin -d admin -Fc -f /data/postgres/admin.dump
redis-cli -h redis --rdb /data/redis/dump.rdb' || fail "dump commands failed"
[ -s "$TMP/dump/postgres/admin.dump" ] || fail "pg_dump produced no admin.dump"
[ -s "$TMP/dump/redis/dump.rdb" ] || fail "redis-cli --rdb produced no dump.rdb"
ok "admin.dump and dump.rdb written"

step "Staging a LOG-3 archived log under the backup-dump tree (as the bridge does)"
mkdir -p "$TMP/dump/log-archive/${LOG3_SERVER_ID}"
printf '%s\n' "$LOG3_VALUE" > "$TMP/dump/log-archive/${LOG3_SERVER_ID}/${LOG3_LOG_NAME}"
ok "archived log staged at log-archive/${LOG3_SERVER_ID}/${LOG3_LOG_NAME}"

step "restic init + backup + forget --prune (asserting retention flags)"
tool 'restic init' || fail "restic init failed"
tool 'restic backup /data' || fail "restic backup failed"
tool 'restic forget --keep-daily 7 --keep-weekly 4 --keep-monthly 6 --prune' \
  || fail "restic forget with retention flags failed"
tool 'restic snapshots' >/dev/null || fail "restic snapshots failed"
ok "snapshot created and retention accepted"

# ── simulate `docker compose down -v` ───────────────────────────────────────
step "Destroying the source databases (simulating down -v)"
docker rm -fv "$PG1" "$RD1" >/dev/null
docker volume inspect "$PG1_VOL" >/dev/null 2>&1 && fail "docker rm -fv leaked PG1's anonymous volume ($PG1_VOL)"
ok "source postgres + redis removed (including the anonymous volume)"

# ── restore into a FRESH stack ──────────────────────────────────────────────
step "Starting fresh empty Postgres + Redis"
docker run -d --name "$PG2" --network "$NET" --network-alias postgres \
  -e POSTGRES_USER=admin -e POSTGRES_PASSWORD=admin -e POSTGRES_DB=admin "$PG_IMG" >/dev/null
PG2_VOL="$(docker inspect "$PG2" --format '{{(index .Mounts 0).Name}}')"
wait_pg "$PG2"

# restore.sh is the source of truth for the restore steps: the staging, pg_restore
# and RDB->AOF scripts are extracted from it verbatim and run here, so a change
# to any of them is exercised by this test instead of drifting in a copy.
# Each script is the single-quoted body that follows a `-T <service> ... -c '`
# line in restore.sh and ends at the next line holding only a closing quote.
restore_script() {
  local script
  script="$(awk -v svc="$1" '
    !grab && $0 ~ ("-T " svc "( sh)? -c .$") { grab = 1; next }
    grab && /^.$/ { exit }
    grab' infrastructure/operations/restore.sh)"
  [ -n "$script" ] || fail "could not extract the $1 script from infrastructure/operations/restore.sh"
  printf '%s' "$script"
}
STAGE_SCRIPT="$(restore_script backup)"
[[ "$STAGE_SCRIPT" == *'restic restore "$RESTORE_SNAPSHOT"'* ]] || fail "staging script not found in infrastructure/operations/restore.sh"
PG_RESTORE_SCRIPT="$(awk '
  /-T backup -c .$/ { block++; grab = block == 3; next }
  grab && /^.$/ { exit }
  grab' infrastructure/operations/restore.sh)"
[[ "$PG_RESTORE_SCRIPT" == *"pg_restore --single-transaction"* ]] || fail "pg_restore script not found in infrastructure/operations/restore.sh"
REDIS_CONVERT="$(restore_script redis)"
[[ "$REDIS_CONVERT" == *"redis-server --dir /data"* ]] || fail "could not extract the Redis conversion script from infrastructure/operations/restore.sh"

step "Staging the dumps from the latest snapshot (restore.sh staging script)"
tool "export RESTORE_SNAPSHOT=latest; ${STAGE_SCRIPT}" || fail "staging the dumps failed"
[ -s "$TMP/dump/restore/admin.dump" ] || fail "staging left no admin.dump"
[ -s "$TMP/dump/restore/dump.rdb" ] || fail "staging left no dump.rdb"
ok "admin.dump and dump.rdb staged under restore/"

step "Restoring Postgres (restore.sh pg_restore script)"
tool "$PG_RESTORE_SCRIPT" || fail "postgres restore failed"
ok "pg_restore --single-transaction --clean --if-exists completed"

step "Converting the staged RDB to an AOF (restore.sh Redis script)"
# The restored redis boots with --appendonly yes, which loads the AOF and would
# ignore a bare dump.rdb, so restore.sh loads the RDB into a one-off server with
# AOF off and rewrites it. As in restore.sh, the redis volume is /data and the
# staged dump is mounted read-only at /restore; REDISCLI_AUTH carries the password
# the one-off server takes (--requirepass "$REDISCLI_AUTH").
docker run --rm --entrypoint /bin/sh -v "$TMP/redis-restore:/data" -v "$TMP/dump/restore:/restore:ro" \
  -e REDISCLI_AUTH="$REDIS_PW" -e REDIS_READY_ATTEMPTS=600 -e REDIS_REWRITE_ATTEMPTS=2000 "$RD_IMG" -c "$REDIS_CONVERT" \
  || fail "RDB->AOF conversion failed"
ok "AOF rebuilt from restored RDB"

step "Starting fresh Redis on the restored AOF"
docker run -d --name "$RD2" --network "$NET" --network-alias redis \
  -v "$TMP/redis-restore:/data" "$RD_IMG" \
  redis-server --dir /data --appendonly yes --save 60 1000 --requirepass "$REDIS_PW" >/dev/null
wait_redis "$RD2"

# ── assertions ──────────────────────────────────────────────────────────────
step "Asserting the seeded data survived the restore"
got_pg="$(docker exec "$PG2" psql -U admin -d admin -tAc \
  "SELECT note FROM ${CANARY_TABLE} WHERE id = 1;" 2>/dev/null | tr -d '[:space:]')"
[ "$got_pg" = "$CANARY_VALUE" ] || fail "postgres row not restored (got '${got_pg}', want '${CANARY_VALUE}')"
ok "postgres canary row restored"

got_rd="$(docker exec -e REDISCLI_AUTH="$REDIS_PW" "$RD2" redis-cli get "$REDIS_KEY" 2>/dev/null)"
[ "$got_rd" = "$REDIS_VALUE" ] || fail "redis key not restored (got '${got_rd}', want '${REDIS_VALUE}')"
ok "redis canary key restored"

step "Asserting the LOG-3 archived log survived the snapshot + restore"
tool 'restic restore latest --target /restore --include /data/log-archive' || fail "restoring the archived log failed"
log3_restored="$TMP/restore/data/log-archive/${LOG3_SERVER_ID}/${LOG3_LOG_NAME}"
[ -f "$log3_restored" ] || fail "archived log missing after restore ($log3_restored)"
got_log3="$(tr -d '[:space:]' < "$log3_restored")"
[ "$got_log3" = "$LOG3_VALUE" ] \
  || fail "archived log content not restored (got '${got_log3}', want '${LOG3_VALUE}')"
ok "LOG-3 archived log restored from snapshot"

# ── the scheduled run, with the backup service's real configuration (#208) ──
# The image's own /usr/local/bin/backup, as go-cron runs it every night, with
# the environment, mounts and healthcheck Compose renders for the backup
# service. A failed run must neither leave the lock that makes every later run
# skip itself nor truncate the last good dump, and the healthcheck must turn
# unhealthy once the last successful snapshot is too old.
step "Rendering the backup service from infrastructure/docker/compose.yml"
env -i PATH="$PATH" HOME="${HOME:-/tmp}" DATA_DIR=/srv/panel-data PANEL_GID=986 JOURNAL_GID=998 \
  PANEL_SECRETS_DIR="$TMP/secrets" \
  POSTGRES_PASSWORD=admin APP_ENCRYPTION_KEY=render SESSION_SECRET=render PANEL_DB_USER=panel_app \
  PANEL_DB_PASSWORD=render REDIS_PASSWORD="$REDIS_PW" REDIS_SIDECAR_PASSWORD=render RESTIC_PASSWORD=citest \
  docker compose -f infrastructure/docker/compose.yml --profile backup config --format json > "$TMP/stack.json" \
  || fail "docker compose config failed for infrastructure/docker/compose.yml"
# Prints one field of the rendered backup service with Compose's `$$` escape
# undone: `env KEY`, `healthcheck` (the CMD-SHELL script) or `target PATH`
# (the source of the mount at PATH).
backup_service() {
  node -e '
    const service = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).services.backup;
    const [field, key] = process.argv.slice(2);
    const value =
      field === "env" ? service.environment[key]
      : field === "healthcheck" ? service.healthcheck.test[1]
      : (service.volumes.find((volume) => volume.target === key) ?? {}).source;
    if (value == null) process.exit(1);
    process.stdout.write(String(value).replaceAll("$$", "$"));
  ' "$TMP/stack.json" "$@"
}
SOURCES="$(backup_service env RESTIC_BACKUP_SOURCES)" || fail "backup has no RESTIC_BACKUP_SOURCES"
HEALTH="$(backup_service healthcheck)" || fail "backup has no healthcheck"
backup_env=()
for key in PRE_COMMANDS POST_COMMANDS_SUCCESS POST_COMMANDS_EXIT RESTIC_FORGET_ARGS \
  BACKUP_LAST_SUCCESS_MARKER BACKUP_MAX_AGE_HOURS; do
  # A key the service does not set is left unset, as in the real container;
  # the steps below fail on whatever its absence breaks.
  if value="$(backup_service env "$key")"; then backup_env+=(-e "$key=$value"); fi
done
ok "sources: $SOURCES"

step "Starting a backup container with the rendered configuration"
SCHED="$TMP/scheduled"
CONFIG_SERVER_ID="019dbaa5-5678-7abc-8def-0123456789ab"
CONFIG_VALUE="ServerName=\"INFRA8-config-$RANDOM\""
mkdir -p "$SCHED/repo" "$SCHED/dump" "$SCHED/media" "$SCHED/configs/${CONFIG_SERVER_ID}/ServerConfig"
printf '%s\n' "$CONFIG_VALUE" > "$SCHED/configs/${CONFIG_SERVER_ID}/ServerConfig/Server.cfg"
docker run -d --name "$BK" --network "$NET" --entrypoint /bin/sh \
  -e RESTIC_REPOSITORY=/backup/repo -e RESTIC_PASSWORD=citest -e POSTGRES_PASSWORD=admin \
  -e REDISCLI_AUTH="$REDIS_PW" -e RESTIC_BACKUP_SOURCES="$SOURCES" -e BACKUP_CHECK_WEEKDAY=every \
  "${backup_env[@]}" \
  -v "$SCHED/repo:/backup" -v "$SCHED/dump:/data" -v "$SCHED/media:/media:ro" \
  -v "$SCHED/configs:/servers/configs:ro" \
  "$TOOL_IMG" -c 'exec tail -f /dev/null' >/dev/null
docker exec "$BK" restic init >/dev/null || fail "restic init failed in the backup container"
snapshot_count() { docker exec "$BK" restic snapshots --json | node -e 'process.stdout.write(String(JSON.parse(require("fs").readFileSync(0, "utf8")).length))'; }
dump_digest() { docker exec "$BK" sha256sum /data/postgres/admin.dump | cut -d' ' -f1; }
ok "container $BK on $NET"

step "A scheduled run takes a snapshot"
docker exec "$BK" /usr/local/bin/backup > "$TMP/run1.log" 2>&1 || { cat "$TMP/run1.log" >&2; fail "the first scheduled run failed"; }
docker exec "$BK" test -s /data/postgres/admin.dump || fail "the first run left no admin.dump"
GOOD_DUMP="$(dump_digest)"
[ "$(snapshot_count)" = 1 ] || fail "the first run took no snapshot"
docker exec "$BK" test ! -e /run/lock/backup.lock || fail "a successful run left its lock behind"
ok "snapshot 1 taken, lock released"

step "A run whose pg_dump fails (database unreachable) leaves no lock and keeps the last good dump"
docker network disconnect "$NET" "$BK"
if docker exec "$BK" /usr/local/bin/backup > "$TMP/run2.log" 2>&1; then
  cat "$TMP/run2.log" >&2
  fail "a run without a reachable database exited 0"
fi
grep -q 'pg_dump: error' "$TMP/run2.log" || { cat "$TMP/run2.log" >&2; fail "the failed run did not fail in pg_dump"; }
problems=""
docker exec "$BK" test ! -e /run/lock/backup.lock || problems+=" the failed run left /run/lock/backup.lock, so every later run would skip itself;"
[ "$(dump_digest)" = "$GOOD_DUMP" ] || problems+=" the failed pg_dump replaced the last good admin.dump;"
[ -z "$problems" ] || fail "${problems%;}"
docker network connect "$NET" "$BK"
ok "lock released, admin.dump unchanged"

step "The next run is not skipped and takes a snapshot"
docker exec "$BK" /usr/local/bin/backup > "$TMP/run3.log" 2>&1 || { cat "$TMP/run3.log" >&2; fail "the run after a failed one did not succeed"; }
grep -q 'Backup already running' "$TMP/run3.log" && fail "the run after a failed one was skipped as already running"
[ "$(snapshot_count)" = 2 ] || fail "the run after a failed one took no snapshot"
ok "snapshot 2 taken"

step "A run that overlaps a running one is skipped and leaves that run's lock alone"
docker exec "$BK" touch /run/lock/backup.lock
if docker exec "$BK" /usr/local/bin/backup > "$TMP/run4.log" 2>&1; then fail "an overlapping run exited 0"; fi
grep -q 'Backup already running' "$TMP/run4.log" || { cat "$TMP/run4.log" >&2; fail "an overlapping run was not skipped"; }
docker exec "$BK" test -e /run/lock/backup.lock || fail "a skipped run removed the lock of the run in progress"
docker exec "$BK" rm -f /run/lock/backup.lock
ok "skipped; the running job's lock is intact"

step "The healthcheck follows the age of the last successful snapshot"
docker exec "$BK" sh -c "$HEALTH" >/dev/null || fail "healthcheck unhealthy right after a successful snapshot"
sleep 1
stale_output="$(docker exec -e BACKUP_MAX_AGE_HOURS=0 "$BK" sh -c "$HEALTH" 2>&1)" \
  && fail "healthcheck stayed healthy with a snapshot older than BACKUP_MAX_AGE_HOURS"
[[ "$stale_output" == *BACKUP_STALE* ]] || fail "a stale snapshot printed no BACKUP_STALE line (got '${stale_output}')"
ok "healthy when fresh, BACKUP_STALE when older than the limit"

step "Server config directories are in the snapshot and restore one by one"
CONFIGS_SOURCE="$(backup_service target /servers/configs)" || fail "backup does not mount /servers/configs"
[ "$CONFIGS_SOURCE" = /srv/panel-data/servers/configs ] \
  || fail "/servers/configs is mounted from '$CONFIGS_SOURCE', not \${DATA_DIR}/servers/configs"
docker exec "$BK" restic ls latest | grep -x "/servers/configs/${CONFIG_SERVER_ID}/ServerConfig/Server.cfg" >/dev/null \
  || fail "the snapshot does not hold /servers/configs/${CONFIG_SERVER_ID}/ServerConfig/Server.cfg"
docker exec "$BK" restic restore latest --target /tmp/configs-restore --include "/servers/configs/${CONFIG_SERVER_ID}" >/dev/null \
  || fail "restoring the server config directory failed"
got_config="$(docker exec "$BK" cat "/tmp/configs-restore/servers/configs/${CONFIG_SERVER_ID}/ServerConfig/Server.cfg")"
[ "$got_config" = "$CONFIG_VALUE" ] || fail "server config not restored (got '${got_config}', want '${CONFIG_VALUE}')"
docker rm -fv "$BK" >/dev/null
ok "Server.cfg restored from the snapshot"

# ── reclaim the restored stack up front (the EXIT trap below is now a no-op
# for containers, and still handles the network + temp dir) ─────────────────
step "Reclaiming the restored stack and asserting no anonymous volumes leaked"
docker rm -fv "$PG2" "$RD2" >/dev/null
docker volume inspect "$PG2_VOL" >/dev/null 2>&1 && fail "docker rm -fv leaked PG2's anonymous volume ($PG2_VOL)"
ok "restored postgres + redis removed (including anonymous volumes)"

printf '\n%bPASS%b — backup → down -v → restore round-trip verified for Postgres, Redis, LOG-3 archived logs and server configs; failed scheduled runs recover.\n' \
  "${C_GREEN}${C_BOLD}" "${C_RST}"
