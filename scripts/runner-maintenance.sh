#!/usr/bin/env bash
# Keeps the self-hosted runners (scripts/install-ci-runner.sh) healthy and the
# host's disk bounded. A systemd timer runs it every 10 minutes as root.
#
#   * restarts a runner service that is inactive or has a number of
#     Runner.Listener processes other than one (a stale listener from an
#     earlier restart makes two listeners share one work directory);
#   * with GH_TOKEN set (read-only Actions and Administration, see
#     docs/operations/deployment.md#runners): restarts a runner that GitHub
#     reports online and idle, with no local Runner.Worker, while a queued job
#     whose labels it carries has waited RUNNER_STALL_MINUTES (default 5) - the
#     listener stall of actions/runner#4444 that the checks above cannot see. It
#     restarts once per job: when the unit already started after the job was
#     queued it only warns, naming the run, which must be cancelled and
#     dispatched again (a restart does not release a stuck job);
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
REPO="${RUNNER_REPO:-seregatipich/squad-admin-panel}"
STALL_MINUTES="${RUNNER_STALL_MINUTES:-5}"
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

if [[ -n "${GH_TOKEN:-}" ]]; then
  now="$(date +%s)"
  api_runners="$(gh api --paginate "repos/$REPO/actions/runners" \
    --jq '.runners[] | [.name, .status, (.busy | tostring), ([.labels[].name] | join(","))] | @tsv')" ||
    log "listing runners through the GitHub API failed" user.warning
  queued_jobs=""
  for run_status in queued in_progress; do
    for run_id in $(gh api "repos/$REPO/actions/runs?status=${run_status}&per_page=100" --jq '.workflow_runs[].id'); do
      queued_jobs+="$(gh api "repos/$REPO/actions/runs/${run_id}/jobs" \
        --jq '.jobs[] | select(.status == "queued") | [.run_id, .created_at, (.labels | join(","))] | @tsv')"$'\n'
    done
  done
  while IFS=$'\t' read -r name status busy labels; do
    dir="$RUNNERS_DIR/$name/"
    [[ -d "$dir" && "$status" == online && "$busy" == false ]] || continue
    pgrep -f "^${dir}bin/Runner.Worker" >/dev/null && continue
    while IFS=$'\t' read -r run_id created job_labels; do
      [[ -n "$run_id" ]] || continue
      created_at="$(date -d "$created" +%s)"
      waited=$(((now - created_at) / 60))
      ((waited >= STALL_MINUTES)) || continue
      IFS=, read -ra wanted <<<"$job_labels"
      carries_all=1
      for label in "${wanted[@]}"; do
        [[ ",${labels,,}," == *",${label,,},"* ]] || carries_all=0
      done
      ((carries_all)) || continue
      unit="actions-runner-${name}.service"
      started_at="$(date -d "$(systemctl show -p ActiveEnterTimestamp --value "$unit")" +%s)"
      if ((started_at > created_at)); then
        log "$unit: run $run_id has waited ${waited} min although the runner restarted after it was queued; cancel run $run_id and dispatch it again" user.warning
      else
        log "$unit: online and idle while run $run_id has waited ${waited} min for its labels; restarting (cancel run $run_id and dispatch it again)" user.warning
        systemctl restart "$unit"
      fi
      break
    done <<<"$queued_jobs"
  done <<<"$api_runners"
fi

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
