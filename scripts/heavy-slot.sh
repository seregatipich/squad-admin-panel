#!/usr/bin/env bash
# heavy-slot.sh — run a heavy command only when one of a few host-wide slots is free.
#
#   bash scripts/heavy-slot.sh pnpm --filter @squad/web exec vitest run <file>
#   bash scripts/heavy-slot.sh pnpm exec tsc --noEmit -p apps/web
#
# The stand host has 4 physical cores and 16 GB of RAM and is shared by the stand, the CI
# runners and every parallel agent session. Three concurrent `tsc` runs (about 1.4 GB each)
# plus vitest and biome from other sessions kept the agent slice CPU-throttled in 44 % of
# its periods and at its memory limit (#244), so the work queues here instead: at most
# HEAVY_SLOTS commands (default 2) run at once on the host, whichever session starts them.
# A command that finds every slot busy waits (checking every 2 s) for up to HEAVY_SLOT_WAIT
# seconds (default 1800) and then fails with exit 1. The command runs at niceness
# HEAVY_SLOT_NICE (default 10), keeps the slot until it and its children exit, and its exit
# status is the script's.
#
# Slots are flock(1) files named squad-heavy-slot.<n> in HEAVY_SLOT_DIR (default /tmp). Like
# the pre-push lock they are created world-writable and opened read-only: /tmp is sticky
# and fs.protected_regular refuses a create-open of a file another user made, which flock
# does not need.
set -euo pipefail

slots="${HEAVY_SLOTS:-2}"
slot_dir="${HEAVY_SLOT_DIR:-/tmp}"
max_wait="${HEAVY_SLOT_WAIT:-1800}"
nice_level="${HEAVY_SLOT_NICE:-10}"

if [ "$#" -eq 0 ]; then
  echo "usage: heavy-slot.sh <command> [args...]" >&2
  exit 2
fi
if ! command -v flock >/dev/null 2>&1; then
  echo "[heavy-slot] flock is not installed; running without a slot" >&2
  exec "$@"
fi

deadline=$((SECONDS + max_wait))
announced=
while :; do
  for ((slot = 1; slot <= slots; slot++)); do
    slot_file="$slot_dir/squad-heavy-slot.$slot"
    (umask 0 && : >>"$slot_file") 2>/dev/null || true
    { exec {slot_fd}<"$slot_file"; } 2>/dev/null || continue
    if flock -n "$slot_fd"; then
      exec nice -n "$nice_level" "$@"
    fi
    exec {slot_fd}<&-
  done
  if [ "$SECONDS" -ge "$deadline" ]; then
    echo "[heavy-slot] gave up after ${max_wait}s: all $slots slots stayed busy" >&2
    exit 1
  fi
  if [ -z "$announced" ]; then
    echo "[heavy-slot] all $slots slots are busy; waiting (up to ${max_wait}s)" >&2
    announced=1
  fi
  sleep 2
done
