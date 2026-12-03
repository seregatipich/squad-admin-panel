#!/usr/bin/env bash
# Local pre-push checklist. A push to `dev` deploys the development stand
# straight away, without tests, so this is the only check a change gets before
# it reaches the stand; the full suite runs in `ci` once the tip is promoted to
# `master`, and that run stays the authoritative gate. The default run is
# therefore narrow — about a minute when warm and alone on the host, much
# longer behind the per-host lock (git holds the SSH session open meanwhile, so
# the push needs ssh keepalives, #298). Any failed item blocks the push;
# bypass in a genuine emergency with `git push --no-verify`.
#
# Nothing that applies to the diff is skipped silently: only steps that do not
# apply to the diff (no package changed, no scripts changed) are reported as skipped.
#
# Wired in via lefthook (`pre-push` → command `checklist`), which starts it on
# every push; the script itself returns at once for a push that does not update
# `dev` (see "Only a push that updates `dev` is gated" below), so the dev→master
# promotion is not gated. With nothing changed since origin/dev it only fetches,
# lints and scans.
#
# Before anything else it puts a Node that satisfies package.json `engines.node`
# first on PATH (`$HOME/.local/node<major>/bin`, then nvm) and refuses to run on a
# Node older than that (see the checks below the argument handling). Only one
# checklist runs at a time on a host: parallel agent pushes queue on a lock
# (PREPUSH_LOCK, default /tmp/squad-prepush.lock) instead of overloading the CPUs.
#
# Default run, in order:
#   1. git fetch origin dev; offline, the local origin/dev ref is used as is.
#   2. biome check of the source directories.
#   3. gitleaks secret scan of origin/dev..HEAD (only if gitleaks is installed).
#   4. typecheck and type-aware lint (`lint:types`) of the packages changed since
#      origin/dev and their dependents, and `pnpm typecheck:scripts` when a
#      scripts/**/*.ts file or scripts/tsconfig.json changed.
#   5. tests of the changed packages only, not their dependents.
#   6. pnpm test:scripts when scripts/, infrastructure/ or .github/ changed; for any other
#      non-empty diff only the three suites
#      that guard the whole tree (env-docs, images, toolchain).
#
# Only a push that updates `dev` is gated. A work-branch push deploys nothing
# and the same diff is checked in full when it reaches dev; a master push is the
# fast-forward promotion of a dev tip this checklist already passed. lefthook
# feeds the native pre-push lines on stdin (`<local ref> <local sha> <remote ref>
# <remote sha>`); when any remote ref is refs/heads/dev, or stdin carries no
# lines (a manual run), the checklist runs. FULL=1 always runs.
#
# "Changed since origin/dev" is measured from the merge base, like
# `git diff origin/dev...`: step 1 moves origin/dev, and measured from its tip
# every commit that landed on dev after this branch forked would count as a
# change of this branch — one turbo global dependency among them marks every
# package changed.
#
# FULL=1 runs the old full gate instead: full typecheck (packages and the
# scripts program), `biome check .`, the production build, gitleaks,
# test:scripts, test:cov and the mutation suite. Use it before a promotion you want to
# be confident about.
#
# Not run locally: Docker image builds.
#
# Turbo 2.9 already shares one cache between all worktrees of the clone (the
# main checkout's .turbo/cache), so packages another worktree built or
# typechecked are cache hits here; an exported TURBO_CACHE_DIR overrides it.
#
# Env knobs:
#   FULL=1                        run the full gate described above.
#   SKIP_BUILD=1                  with FULL=1, skip the production build.
#   PREPUSH_TURBO_CONCURRENCY=<n> parallel turbo tasks for package tests
#                                 (default 2).
set -uo pipefail
cd "$(git rev-parse --show-toplevel)" || exit 1

if [ "${FULL:-0}" != "1" ] && [ ! -t 0 ]; then
  pushed_refs=""
  while read -r -t 1 _ _ remote_ref _; do pushed_refs+="${remote_ref}"$'\n'; done
  if [ -n "$pushed_refs" ] && ! grep -qx 'refs/heads/dev' <<<"$pushed_refs"; then
    echo "[checklist] skipped — this push does not update dev (work branches and the master promotion are not gated here)"
    exit 0
  fi
fi

# The Node the repository declares may be installed but not first on PATH (agent
# sessions and git hooks start non-login shells that never read the profile), so
# look for it in the places the stand host and nvm install it before the guard
# below gives up on the default `node`.
declared_node_major() {
  node -e 'const r = (require("./package.json").engines || {}).node || ""; console.log((r.match(/\d+/) || [0])[0])' 2>/dev/null
}
if [ -f package.json ]; then
  wanted_major="$(declared_node_major)"
  actual_major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  if [ -n "$wanted_major" ] && [ "$actual_major" -lt "$wanted_major" ]; then
    for candidate in "$HOME/.local/node$wanted_major/bin" "$HOME"/.nvm/versions/node/v"$wanted_major".*/bin; do
      if [ -x "$candidate/node" ]; then PATH="$candidate:$PATH"; export PATH; break; fi
    done
  fi
fi

# The repository declares its Node range in package.json `engines`. A suite run
# on another major gives results that mean nothing (a passing run hides what
# breaks on the declared Node, a failing one blames the wrong thing), so the
# checklist refuses to run on it rather than only warn like pnpm does.
if [ -f package.json ] && ! node_error="$(node -e '
  const range = (require("./package.json").engines || {}).node || "";
  const wanted = Number((range.match(/\d+/) || [0])[0]);
  const actual = Number(process.versions.node.split(".")[0]);
  if (actual < wanted) {
    console.log(`Node ${process.versions.node} is on PATH but package.json engines.node is "${range}"`);
    process.exit(1);
  }
' 2>&1)"; then
  printf '\033[31m✗ [checklist] %s — put the declared Node first on PATH (nvm/fnm read .nvmrc) and push again\033[0m\n' "${node_error:-node is not available}" >&2
  exit 1
fi

# PREPUSH_LOCK_HELD marks a checklist started from inside another one (test:scripts runs
# this script's own tests), which must not wait for the lock its parent holds. The lock file is
# created world-writable and opened read-only: /tmp is sticky and fs.protected_regular refuses a
# create-open of a file another user (a CI runner, say) made, which flock does not need. A lock
# that cannot be opened is skipped with a warning instead of blocking the push.
if [ -z "${PREPUSH_LOCK_HELD:-}" ] && command -v flock >/dev/null 2>&1; then
  prepush_lock="${PREPUSH_LOCK:-/tmp/squad-prepush.lock}"
  (umask 0 && : >>"$prepush_lock") 2>/dev/null
  if { exec 9<"$prepush_lock"; } 2>/dev/null; then
    if ! flock -n 9; then
      echo "[checklist] another checklist is running on this host; waiting for it (up to 30 min)"
      flock -w 1800 9 || { echo "[checklist] gave up waiting for the other checklist" >&2; exit 1; }
    fi
    export PREPUSH_LOCK_HELD=1
  else
    echo "[checklist] could not open $prepush_lock; running without the per-host lock" >&2
  fi
fi

fail=0
declare -a passed=() failed=() skipped=()

run_step() { # <name> <cmd...>
  local name="$1"; shift
  printf '\n\033[1m=== [checklist] %s ===\033[0m\n' "$name"
  if "$@"; then
    printf '\033[32m✓ %s\033[0m\n' "$name"; passed+=("$name")
  else
    printf '\033[31m✗ %s FAILED\033[0m\n' "$name"; failed+=("$name"); fail=1
  fi
}
skip_step() { printf '\n… [checklist] %s — skipped (%s)\n' "$1" "$2"; skipped+=("$1"); }
fail_step() { printf '\n\033[31m✗ [checklist] %s — %s\033[0m\n' "$1" "$2"; failed+=("$1"); fail=1; }
warn() { printf '\033[33m! %s\033[0m\n' "$*"; }

scan_secrets() {
  if command -v gitleaks >/dev/null 2>&1; then
    run_step "gitleaks" gitleaks git --config .github/gitleaks.toml --no-banner --redact --exit-code 1 --log-opts "origin/dev..HEAD"
  else
    fail_step "gitleaks" "not installed — install it (https://github.com/gitleaks/gitleaks) or bypass with --no-verify"
  fi
}

run_changed() {
  local base listing changed_files file name
  local -a filters=()
  local scripts_changed=0 scripts_ts_changed=0

  if ! base="$(git merge-base origin/dev HEAD 2>/dev/null)"; then
    fail_step "changes since origin/dev" "no merge base with origin/dev; run: git fetch origin dev"
    return
  fi

  if ! listing="$(pnpm turbo ls --filter="[$base]" --output=json 2>/dev/null |
    node -e 'let s="";process.stdin.on("data",(d)=>{s+=d}).on("end",()=>{for(const p of JSON.parse(s).packages.items)console.log(`${p.name}\t${p.path}`)})')"; then
    fail_step "changes since origin/dev" "turbo ls --filter=[$base] failed"
    return
  fi
  changed_files="$(git diff --name-only --diff-filter=d "$base"; git ls-files --others --exclude-standard)"

  if [ -z "$listing" ]; then
    skip_step "typecheck" "no package changed since origin/dev"
    skip_step "package tests" "no package changed since origin/dev"
  else
    run_step "typecheck (changed since origin/dev, with dependents)" \
      pnpm turbo run typecheck --filter="...[$base]"
    run_step "lint:types (changed since origin/dev, with dependents)" \
      pnpm turbo run lint:types --filter="...[$base]"
    while IFS=$'\t' read -r name _; do
      [ -n "$name" ] && filters+=("--filter=$name")
    done <<<"$listing"
  fi

  while IFS= read -r file; do
    case "$file" in
      scripts/* | infrastructure/* | .github/*) scripts_changed=1 ;;
    esac
    case "$file" in
      scripts/*.ts | scripts/tsconfig.json) scripts_ts_changed=1 ;;
    esac
  done <<<"$changed_files"

  # The scripts program is no workspace package, so the turbo typecheck above never covers it.
  if [ "$scripts_ts_changed" = 1 ]; then
    run_step "scripts typecheck" pnpm typecheck:scripts
  fi

  if [ ${#filters[@]} -gt 0 ]; then
    run_step "package tests (changed since origin/dev)" pnpm turbo run test \
      --concurrency="${PREPUSH_TURBO_CONCURRENCY:-2}" "${filters[@]}"
  fi

  if [ "$scripts_changed" = 1 ]; then
    run_step "operations and verification script tests" pnpm test:scripts
  elif [ -n "$changed_files" ]; then
    # Three suites of the full set read the whole tree (undocumented process.env reads,
    # undeclared runtime imports, workspace policy), and the stand deploy runs no tests:
    # without them such a change first fails in master ci.
    run_step "tree-wide script guards" pnpm exec tsx --test \
      scripts/env-docs.test.ts scripts/images.test.ts scripts/toolchain.test.ts
  fi
}

run_full() {
  run_step "typecheck" pnpm turbo run typecheck
  run_step "scripts typecheck" pnpm typecheck:scripts
  run_step "biome" pnpm exec biome check . --error-on-warnings
  if [ "${SKIP_BUILD:-0}" = "1" ]; then
    skip_step "build" "SKIP_BUILD=1"
  else
    run_step "build" pnpm turbo run build
  fi
  scan_secrets
  run_step "operations and verification script tests" pnpm test:scripts
  run_step "tests (full coverage)" pnpm test:cov
  run_step "mutation tests (full)" pnpm turbo run test:mutation
}

printf '\n\033[1m=== [checklist] fetch origin dev ===\033[0m\n'
git fetch -q origin dev || warn "could not fetch origin dev — comparing against the local origin/dev ref"

if [ "${FULL:-0}" = "1" ]; then
  run_full
else
  run_step "biome" pnpm exec biome check apps packages scripts --error-on-warnings
  scan_secrets
  run_changed
fi

printf '\n\033[1m=== pre-push checklist summary ===\033[0m\n'
[ ${#passed[@]}  -gt 0 ] && printf '  passed:  %s\n' "${passed[*]}"
[ ${#skipped[@]} -gt 0 ] && printf '  skipped: %s\n' "${skipped[*]}"
[ ${#failed[@]}  -gt 0 ] && printf '  \033[31mfailed:  %s\033[0m\n' "${failed[*]}"

if [ "$fail" = "0" ]; then
  printf '\033[32m✓ pre-push checklist passed\033[0m\n'
else
  printf '\033[31m✗ pre-push checklist FAILED — fix the items above, or bypass with --no-verify\033[0m\n'
fi
exit "$fail"
