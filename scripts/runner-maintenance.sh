#!/usr/bin/env bash
# Keeps the self-hosted runners (scripts/install-ci-runner.sh) healthy and the
# host's disk bounded. A systemd timer runs it every 10 minutes as root.
#
#   * restarts a runner service that is inactive or has a number of
#     Runner.Listener processes other than one (a stale listener from an
#     earlier restart makes two listeners share one work directory);
#   * trims BuildKit's layer cache to RUNNER_BUILD_CACHE_KEEP (default 30GB),
#     removes dangling images older than a day, clears the runners' temp
#     directories, old diagnostic logs and Turbo entries unused for a week;
#   * warns in the journal (tag runner-maintenance, priority warning) when
#     the root filesystem is more than RUNNER_DISK_WARN_PERCENT (default 85)
#     full.
# Volumes and containers are never touched: the stand's data lives there.
set -uo pipefail

RUNNERS_DIR="${RUNNER_ROOT:-/opt/actions-runner}"
BUILD_CACHE_KEEP="${RUNNER_BUILD_CACHE_KEEP:-30GB}"
DISK_WARN_PERCENT="${RUNNER_DISK_WARN_PERCENT:-85}"
TURBO_CACHE_DIR="${TURBO_CACHE_DIR:-/var/lib/gha-ci/.cache/turbo}"

log() {
  logger -t runner-maintenance -p "${2:-user.info}" -- "$1"
  echo "$1"
}

for dir in "$RUNNERS_DIR"/*/; do
  name="$(basename "$dir")"
  unit="actions-runner-${name}.service"
  systemctl cat "$unit" >/dev/null 2>&1 || continue
  listeners="$(pgrep -fc "^${dir}bin/Runner.Listener" || true)"
  if ! systemctl is-active --quiet "$unit" || [[ "$listeners" != 1 ]]; then
    log "$unit: active=$(systemctl is-active "$unit") listeners=${listeners}; restarting" user.warning
    systemctl restart "$unit"
  fi
done

docker builder prune --force --keep-storage "$BUILD_CACHE_KEEP" >/dev/null 2>&1 ||
  log "docker builder prune failed" user.warning
docker image prune --force --filter until=24h >/dev/null 2>&1 || true

for dir in "$RUNNERS_DIR"/*/; do
  find "${dir}_work/_temp" -mindepth 1 -mtime +1 -delete 2>/dev/null || true
  find "${dir}_diag" -type f -mtime +7 -delete 2>/dev/null || true
done
[[ -d "$TURBO_CACHE_DIR" ]] && find "$TURBO_CACHE_DIR" -type f -atime +7 -delete 2>/dev/null

used="$(df --output=pcent / | tail -1 | tr -dc '0-9')"
if ((used >= DISK_WARN_PERCENT)); then
  log "root filesystem is ${used}% full (warn at ${DISK_WARN_PERCENT}%)" user.warning
fi
exit 0
