#!/usr/bin/env bash
# Keeps the self-hosted runners (infrastructure/operations/install-ci-runner.sh) healthy and the
# host's disk bounded. A systemd timer runs it every 10 minutes as root.
#
#   * restarts a runner service that is inactive or has a number of
#     Runner.Listener processes other than one (a stale listener from an
#     earlier restart makes two listeners share one work directory);
#   * with GH_TOKEN set (read-only Actions and Administration, see
#     docs/operations/deployment.md#runners): restarts a runner that GitHub
#     reports online and idle, with no local Runner.Worker, while a queued job
#     whose labels it carries has waited RUNNER_STALL_MINUTES (default 5, accepted
#     range 1..999999, anything else falls back to 5 with a warning) - the
#     listener stall of actions/runner#4444 that the checks above cannot see. It
#     restarts once per job: when the unit already started after the job was
#     queued it only warns, naming the run, which must be cancelled and
#     dispatched again (a restart does not release a stuck job). A runner gets
#     at most one action per pass, for the first matching job in API order
#     (newest run first): a job that only produced the warning therefore hides
#     a newer stalled job until it is cancelled, and the next pass sees the
#     newer one. The check trusts nothing it cannot parse: when any GitHub API
#     call fails it logs once and skips the whole pass, and a job without a
#     numeric run id, a creation time or labels never matches. Residual race:
#     the API's busy=false snapshot can be a few seconds stale, so a runner that
#     has just picked up a job can be restarted; the window is about a second
#     and needs a job that was already queued for RUNNER_STALL_MINUTES;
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

# Accepted range 1..999999: more than six digits would wrap 64-bit arithmetic to a
# negative number (restarting every idle runner each pass), and 0 would restart an
# idle runner for any job that was just queued.
if [[ ! "$STALL_MINUTES" =~ ^[0-9]{1,6}$ ]] || ((10#$STALL_MINUTES < 1)); then
  log "RUNNER_STALL_MINUTES='${STALL_MINUTES}' is not a whole number of minutes from 1 to 999999; using 5" user.warning
  STALL_MINUTES=5
fi
STALL_MINUTES=$((10#$STALL_MINUTES))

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

# Restarts the runners GitHub reports online and idle while a job for their
# labels sits queued. Returns without acting when any API call fails: gh prints
# the HTTP error body on stdout, so the output of a failed call is never parsed.
restart_stalled_runners() {
  local now api_runners run_status run_ids run_id jobs queued_jobs=""
  now="$(date +%s)"
  api_runners="$(gh api --paginate "repos/$REPO/actions/runners" \
    --jq '.runners[] | [.name, .status, (.busy | tostring), ([.labels[].name] | join(","))] | @tsv')" || {
    log "listing runners through the GitHub API failed; skipping the queue check" user.warning
    return
  }
  # Queued jobs are one line each, fields separated by the unit separator
  # (0x1f): unlike a tab it is not whitespace for read, so an empty field stays
  # an empty field instead of shifting the ones after it.
  for run_status in queued in_progress; do
    run_ids="$(gh api "repos/$REPO/actions/runs?status=${run_status}&per_page=100" \
      --jq '.workflow_runs[].id')" || {
      log "listing ${run_status} runs through the GitHub API failed; skipping the queue check" user.warning
      return
    }
    for run_id in $run_ids; do
      jobs="$(gh api "repos/$REPO/actions/runs/${run_id}/jobs" \
        --jq '.jobs[] | select(.status == "queued") | [(.run_id // "" | tostring), (.created_at // ""), (.labels | join(","))] | join("\u001f")')" || {
        log "listing the jobs of run ${run_id} through the GitHub API failed; skipping the queue check" user.warning
        return
      }
      queued_jobs+="${jobs}"$'\n'
    done
  done

  local name status busy labels dir unit created job_labels created_at waited started_at
  local -a wanted
  local carries_all label
  while IFS=$'\t' read -r name status busy labels; do
    dir="$RUNNERS_DIR/$name/"
    unit="actions-runner-${name}.service"
    [[ -d "$dir" && "$status" == online && "$busy" == false ]] || continue
    systemctl cat "$unit" >/dev/null 2>&1 || continue
    pgrep -f "^${dir}bin/Runner.Worker" >/dev/null && continue
    while IFS=$'\x1f' read -r run_id created job_labels; do
      [[ "$run_id" =~ ^[0-9]+$ && -n "$created" && -n "$job_labels" ]] || continue
      created_at="$(date -d "$created" +%s)" || continue
      waited=$(((now - created_at) / 60))
      ((waited >= STALL_MINUTES)) || continue
      IFS=, read -ra wanted <<<"$job_labels"
      carries_all=1
      for label in "${wanted[@]}"; do
        [[ ",${labels,,}," == *",${label,,},"* ]] || carries_all=0
      done
      ((carries_all)) || continue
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
}

if [[ -n "${GH_TOKEN:-}" ]]; then
  restart_stalled_runners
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
