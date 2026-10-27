#!/usr/bin/env bash
# Installs (or reinstalls) a GitHub Actions self-hosted runner for this
# repository on the stand host, as a systemd service with resource limits.
#
#   bash infrastructure/operations/install-ci-runner.sh deploy     # the runner deploy.yml targets
#   bash infrastructure/operations/install-ci-runner.sh ci <n>     # CI runner number <n> (1, 2, ...)
#
# Run it as the stand owner (the user that owns ~/apps/squad-admin-panel and
# has sudo). It needs `gh` authenticated with admin rights on the repository
# (it mints a one-hour registration token) and Docker on the host.
#
# Roles (docs/development/ci.md explains the trust model):
#   deploy  runs as the stand owner, label `squad-deploy`: it builds the images
#           with the host's Docker and runs infrastructure/operations/deploy-stand.sh, which owns
#           the stand directory and its env file.
#   ci      runs as the dedicated user `gha-ci`, label `squad-ci`: it never sees
#           the stand directory. It is in the docker group (the tests start
#           Postgres/Redis and the images job builds images), which is root
#           equivalent: only commits pushed to this private repository reach
#           a runner (no workflow has a pull_request trigger).
#
# A timer (infrastructure/operations/runner-maintenance.sh) restarts a runner whose service is
# down or duplicated, keeps BuildKit's cache bounded and warns about a full disk.
#
# Every runner lives in actions-runners.slice, which caps CPU and memory for
# all of them together so a CI run cannot starve the stand: above
# RUNNER_MEMORY_HIGH (default 5G) the kernel reclaims and throttles the runners
# instead of letting the whole host run out, RUNNER_MEMORY_MAX (default 7G) is
# the hard cap, and RUNNER_CPU_QUOTA (default 500%, i.e. five cores) caps CPU.
# RUNNER_MEMORY_LOW (default 1G) protects the runners' first gigabyte from
# reclaim, so a listener keeps answering GitHub's heartbeat while the rest of
# the host is short of memory (a thrashing host loses the job with "The
# self-hosted runner lost communication with the server", #244).
# The runners' processes also carry OOMScoreAdjust=500, so if the host itself
# runs out of memory the kernel kills a CI process before a stand container.
# Containers a job starts run under dockerd, outside the slice; the workflows
# give them their own --cpus/--memory limits.
#
# The stand owner's own sessions (agent sessions and the tests they run in
# worktrees) are the other large memory user and had no limit: the script caps
# the owner's user-<uid>.slice at OWNER_MEMORY_MAX (default 8G, reclaim from
# OWNER_MEMORY_HIGH, default 7G) with at most OWNER_SWAP_MAX (default 2G)
# of swap, so a runaway session is OOM-killed inside its own slice instead of
# pushing the host into swap thrash. The first caps (5500M / 6G / 1G) sat below
# what three agent sessions and their parallel test runs need: the slice lived
# at MemoryHigh, its 1G of swap filled, and the kernel could only evict file
# pages that were faulted straight back in, so a kernel-heavy reclaim loop
# (up to 93 % system CPU, load 40+) replaced the OOM kill it was meant to
# be (#244).
set -euo pipefail

REPO="${RUNNER_REPO:-seregatipich/squad-admin-panel}"
RUNNER_VERSION="${RUNNER_VERSION:-2.338.0}"
RUNNER_SHA256="${RUNNER_SHA256:-af4b794c1bc41d73d40535e3fe092a39f9679cd8d965954c2aca25a05ca41d32}"
RUNNER_ROOT="${RUNNER_ROOT:-/opt/actions-runner}"
CPU_QUOTA="${RUNNER_CPU_QUOTA:-500%}"
MEMORY_HIGH="${RUNNER_MEMORY_HIGH:-5G}"
MEMORY_MAX="${RUNNER_MEMORY_MAX:-7G}"
MEMORY_LOW="${RUNNER_MEMORY_LOW:-1G}"
OWNER_MEMORY_HIGH="${OWNER_MEMORY_HIGH:-7G}"
OWNER_MEMORY_MAX="${OWNER_MEMORY_MAX:-8G}"
OWNER_SWAP_MAX="${OWNER_SWAP_MAX:-2G}"
CI_USER=gha-ci

fatal() {
  echo "fatal: $*" >&2
  exit 1
}

usage() {
  echo "usage: install-ci-runner.sh deploy | ci <n>" >&2
  exit 2
}

role="${1:-}"
case "$role" in
deploy)
  [[ $# -eq 1 ]] || usage
  name=stand-deploy
  label=squad-deploy
  user="$(id -un)"
  ;;
ci)
  [[ $# -eq 2 && "$2" =~ ^[1-9][0-9]?$ ]] || usage
  name="stand-ci-$2"
  label=squad-ci
  user="$CI_USER"
  ;;
*) usage ;;
esac

[[ "$(id -u)" -ne 0 ]] || fatal "run as the stand owner, not root (sudo is used where needed)"
for tool in gh curl tar sha256sum systemctl docker; do
  command -v "$tool" >/dev/null || fatal "$tool is required"
done

dir="$RUNNER_ROOT/$name"
unit="actions-runner-$name.service"

if [[ "$role" == ci ]] && ! id "$CI_USER" >/dev/null 2>&1; then
  echo "==> Creating the $CI_USER system user"
  sudo useradd --system --create-home --home-dir "/var/lib/$CI_USER" --shell /usr/sbin/nologin "$CI_USER"
fi
if [[ "$role" == ci ]]; then
  sudo usermod -aG docker "$CI_USER"
fi

echo "==> Installing runner $RUNNER_VERSION into $dir"
if systemctl list-unit-files "$unit" >/dev/null 2>&1 && systemctl is-active --quiet "$unit"; then
  sudo systemctl stop "$unit"
fi
tarball="$(mktemp --suffix=.tar.gz)"
trap 'rm -f "$tarball"' EXIT
curl -fsSL -o "$tarball" \
  "https://github.com/actions/runner/releases/download/v${RUNNER_VERSION}/actions-runner-linux-x64-${RUNNER_VERSION}.tar.gz"
echo "${RUNNER_SHA256}  ${tarball}" | sha256sum -c --quiet - || fatal "runner tarball checksum mismatch"
sudo mkdir -p "$dir"
sudo tar -xzf "$tarball" -C "$dir"
sudo chown -R "$user:" "$dir"

echo "==> Registering $name (labels: self-hosted, $label)"
token="$(gh api -X POST "repos/$REPO/actions/runners/registration-token" --jq .token)"
[[ -n "$token" ]] || fatal "could not mint a registration token for $REPO"
sudo -u "$user" -H bash -c 'cd "$1" && ./config.sh --unattended --replace \
  --url "https://github.com/$2" --token "$3" --name "$4" --labels "$5" --work _work' \
  _ "$dir" "$REPO" "$token" "$name" "$label"

echo "==> Writing actions-runners.slice (CPUQuota=$CPU_QUOTA, MemoryLow=$MEMORY_LOW, MemoryHigh=$MEMORY_HIGH, MemoryMax=$MEMORY_MAX) and $unit"
sudo tee /etc/systemd/system/actions-runners.slice >/dev/null <<EOF
[Unit]
Description=GitHub Actions self-hosted runners (shared CPU and memory cap)

[Slice]
CPUQuota=$CPU_QUOTA
MemoryLow=$MEMORY_LOW
MemoryHigh=$MEMORY_HIGH
MemoryMax=$MEMORY_MAX
EOF
owner_slice="user-$(id -u).slice"
echo "==> Capping the stand owner's $owner_slice (MemoryHigh=$OWNER_MEMORY_HIGH, MemoryMax=$OWNER_MEMORY_MAX, MemorySwapMax=$OWNER_SWAP_MAX)"
sudo mkdir -p "/etc/systemd/system/$owner_slice.d"
sudo tee "/etc/systemd/system/$owner_slice.d/50-memory-cap.conf" >/dev/null <<EOF
# Agent sessions and their local test runs: cap them so they are OOM-killed
# inside this slice instead of pushing the whole host into swap thrash (#244).
[Slice]
MemoryHigh=$OWNER_MEMORY_HIGH
MemoryMax=$OWNER_MEMORY_MAX
MemorySwapMax=$OWNER_SWAP_MAX
EOF
sudo tee "/etc/systemd/system/$unit" >/dev/null <<EOF
[Unit]
Description=GitHub Actions runner $name ($REPO)
After=network-online.target docker.service
Wants=network-online.target

[Service]
User=$user
WorkingDirectory=$dir
ExecStart=$dir/bin/runsvc.sh
Slice=actions-runners.slice
Nice=10
OOMScoreAdjust=500
IOSchedulingClass=best-effort
IOSchedulingPriority=7
Restart=always
RestartSec=10
# runsvc.sh (the runner's own service entrypoint) turns SIGTERM into SIGINT for
# the listener, which finishes or cancels its job; whatever is still running
# after TimeoutStopSec is killed with the whole cgroup, so a restart never
# leaves a second listener polling for jobs in the same work directory.
KillMode=mixed
KillSignal=SIGTERM
TimeoutStopSec=5min

[Install]
WantedBy=multi-user.target
EOF
echo "==> Installing the maintenance timer (infrastructure/operations/runner-maintenance.sh, every 10 minutes)"
sudo install -m 0755 "$(dirname "$0")/runner-maintenance.sh" /usr/local/sbin/runner-maintenance
sudo tee /etc/systemd/system/runner-maintenance.service >/dev/null <<EOF
[Unit]
Description=Self-hosted runner health and disk maintenance

[Service]
Type=oneshot
Environment=RUNNER_ROOT=$RUNNER_ROOT
Environment=RUNNER_REPO=$REPO
EnvironmentFile=-/etc/runner-maintenance.env
ExecStart=/usr/local/sbin/runner-maintenance
Nice=10
IOSchedulingClass=idle
EOF
sudo tee /etc/systemd/system/runner-maintenance.timer >/dev/null <<EOF
[Unit]
Description=Run the self-hosted runner maintenance every 10 minutes

[Timer]
OnBootSec=2min
OnUnitActiveSec=10min

[Install]
WantedBy=timers.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now runner-maintenance.timer
sudo systemctl enable --now "$unit"
systemctl is-active --quiet "$unit" || fatal "$unit did not start (journalctl -u $unit)"
echo "==> $name is running: $(systemctl show -p MainPID --value "$unit") ($unit)"
