#!/usr/bin/env bash
# Records and compares the CPU and memory pressure a CI job ran under, so a
# test that stalls for tens of seconds (#211) can be classified from numbers:
# reclaim at the slice's MemoryHigh, CPU-quota throttling, or pressure on the
# whole host.
#
#   ci-pressure-snapshot.sh snapshot <file>         write the counters to <file>
#   ci-pressure-snapshot.sh report <before> <after> print both and the deltas
#
# The counters come from the runner slice (infrastructure/operations/install-ci-runner.sh puts
# every runner in actions-runners.slice): the script reads its own cgroup v2
# path from /proc/self/cgroup and walks up to the first ancestor named
# *runners.slice, so it works for whichever runner runs the job; outside a
# runner it falls back to its own cgroup. From that cgroup it keeps
# memory.events (high = MemoryHigh breaches), memory.pressure, cpu.pressure,
# io.pressure and cpu.stat (nr_throttled, throttled_usec); from the host it
# keeps /proc/pressure/{cpu,memory,io}. Every `total=` of a pressure file is a
# cumulative stall time in microseconds, so the delta between two snapshots
# is the stall inside that window
# (https://docs.kernel.org/accounting/psi.html,
# https://docs.kernel.org/admin-guide/cgroup-v2.html).
#
# Diagnostics only: a missing or unreadable file is skipped and the script
# always exits 0, so it can never fail the job it observes.
# CI_PRESSURE_CGROUP_ROOT and CI_PRESSURE_PROC_ROOT override /sys/fs/cgroup
# and /proc for the tests.
set -uo pipefail

CGROUP_ROOT="${CI_PRESSURE_CGROUP_ROOT:-/sys/fs/cgroup}"
PROC_ROOT="${CI_PRESSURE_PROC_ROOT:-/proc}"

# The runner slice that holds this process, or the process's own cgroup.
observed_cgroup() {
  local own candidate
  own="$(sed -n 's/^0:://p' "$PROC_ROOT/self/cgroup" 2>/dev/null | head -n 1)"
  candidate="$own"
  while [[ -n "$candidate" && "$candidate" != / ]]; do
    if [[ "${candidate##*/}" == *runners.slice ]]; then
      echo "$candidate"
      return
    fi
    candidate="${candidate%/*}"
  done
  echo "${own:-/}"
}

# `key value` lines (memory.events, cpu.stat) as `<prefix>.key=value`.
flat_pairs() {
  [[ -r "$2" ]] || return 0
  awk -v prefix="$1" 'NF == 2 && $2 ~ /^[0-9]+$/ { print prefix "." $1 "=" $2 }' "$2"
}

# PSI lines (`some avg10=.. total=N`) as `<prefix>.some_total_us=N`.
pressure_totals() {
  [[ -r "$2" ]] || return 0
  awk -v prefix="$1" '{
    for (i = 2; i <= NF; i++) if ($i ~ /^total=[0-9]+$/) {
      sub(/^total=/, "", $i)
      print prefix "." $1 "_total_us=" $i
    }
  }' "$2"
}

snapshot() {
  local out="$1" cgroup dir resource
  cgroup="$(observed_cgroup)"
  dir="$CGROUP_ROOT${cgroup%/}"
  {
    echo "cgroup=$cgroup"
    echo "time_ms=$(date +%s%3N)"
    flat_pairs cgroup.memory.events "$dir/memory.events"
    flat_pairs cgroup.cpu.stat "$dir/cpu.stat"
    for resource in memory cpu io; do
      pressure_totals "cgroup.$resource.pressure" "$dir/$resource.pressure"
    done
    for resource in memory cpu io; do
      pressure_totals "host.$resource.pressure" "$PROC_ROOT/pressure/$resource"
    done
  } >"$out"
}

report() {
  local before="$1" after="$2"
  if [[ ! -r "$before" || ! -r "$after" ]]; then
    echo "pressure report: no snapshot to compare ($before, $after)"
    return 0
  fi
  awk -F= '
    FNR == NR { first[$1] = $2; next }
    { second[$1] = $2; order[++n] = $1 }
    END {
      window_ms = second["time_ms"] - first["time_ms"]
      printf "pressure report for cgroup %s over %.1f s\n", second["cgroup"], window_ms / 1000
      printf "%-44s %18s %18s %16s\n", "counter", "before", "after", "delta"
      for (i = 1; i <= n; i++) {
        key = order[i]
        if (key == "cgroup" || key == "time_ms" || !(key in first)) continue
        delta = second[key] - first[key]
        note = ""
        if (key ~ /(_us|_usec)$/ && window_ms > 0)
          note = sprintf("  (%.1f s, %.0f%% of the window)", delta / 1e6, delta / 10 / window_ms)
        printf "%-44s %18s %18s %16s%s\n", key, first[key], second[key], delta, note
      }
    }' "$before" "$after"
}

case "${1:-}" in
snapshot)
  [[ $# -eq 2 ]] || { echo "usage: ci-pressure-snapshot.sh snapshot <file>" >&2; exit 0; }
  snapshot "$2" || echo "pressure snapshot failed" >&2
  ;;
report)
  [[ $# -eq 3 ]] || { echo "usage: ci-pressure-snapshot.sh report <before> <after>" >&2; exit 0; }
  report "$2" "$3" || echo "pressure report failed" >&2
  ;;
*)
  echo "usage: ci-pressure-snapshot.sh snapshot <file> | report <before> <after>" >&2
  ;;
esac
exit 0
