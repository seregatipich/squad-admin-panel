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
# Nothing that applies to the diff is skipped silently: a step that needs a
# database fails the push when none can be provisioned, instead of passing with
# a warning (a "passed" push that ran only biome and gitleaks let a build change
# reach the stand untested on 2026-10-27). Only steps that do not apply to the
# diff (no package changed, no scripts changed) are reported as skipped.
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
#   5. tests of the changed packages only, not their dependents. Suites whose
#      tests read DATABASE_URL or REDIS_URL need a database: DATABASE_URL, or one
#      provisioned for this worktree (the stack's own via scripts/new-test-db.sh
#      when `.env` exists, else a memory-capped throwaway Postgres and Redis
#      container pair). When none can be provisioned the push fails. In apps/api,
#      the test files the diff touches run against the database, and a change
#      anywhere in apps/api also runs the service-free half of the suite in full
#      (`pnpm --filter @squad/api test:unit`).
#   6. pnpm test:scripts when scripts/, infrastructure/ or .github/ changed (it needs the
#      database and Redis too); for any other non-empty diff only the three suites
#      that guard the whole tree (env-docs, images, toolchain), which need no database.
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
# test:scripts, test:cov and the mutation suite,
# failing when no database is available. Use it before a promotion you want to
# be confident about.
#
# Not run locally: the Go bridge (`apps/bridge` cannot build on macOS — run
# `go vet ./... && go test -race ./...` there on Linux) and Docker image
# builds.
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

# Resolves a database for the DB-backed suites, at most once per run, and
# succeeds when one is available. An exported DATABASE_URL wins; otherwise the
# worktree's own database is provisioned through scripts/new-test-db.sh (Docker
# stack) or, failing that, created on a native Postgres at 127.0.0.1:5432.
db_resolved=0
ensure_db() {
  if [ "$db_resolved" = 0 ]; then
    db_resolved=1
    provision_db
  fi
  [ -n "${DATABASE_URL:-}" ]
}

# An exported DATABASE_URL whose server is down (the local stack stopped, say)
# would leave every DB-backed suite retrying its connection for minutes; a
# three-second TCP probe turns that into the same skip as having no database.
db_reachable() {
  node -e '
    const url = new URL(process.argv[1]);
    const socket = require("node:net").connect(Number(url.port) || 5432, url.hostname);
    socket.setTimeout(3000, () => process.exit(1));
    socket.on("connect", () => process.exit(0));
    socket.on("error", () => process.exit(1));
  ' "$1" >/dev/null 2>&1
}

# Without a `.env` (every agent worktree and the stand host's checkouts) there is
# no stack to borrow a database from, so start a throwaway Postgres and Redis for
# this worktree, capped in memory like docs/development/local-test-setup.md
# prescribes (runner-maintenance stops them after 2 idle hours and caps any that
# lack a limit). They are named after the worktree and reused between pushes; a
# stopped one is started again, and since the data lives in tmpfs the migration
# runs on every provisioning.
provision_container_db() {
  docker ps >/dev/null 2>&1 || return 0
  local slug pg rd pg_port rd_port tries=0
  slug="$(basename "$PWD" | tr -c 'a-zA-Z0-9_.\n-' '-' | cut -c1-40)"
  pg="pg-prepush-$slug"
  rd="rd-prepush-$slug"
  echo "… provisioning throwaway $pg and $rd"
  if ! docker start "$pg" >/dev/null 2>&1; then
    docker rm -f "$pg" >/dev/null 2>&1
    docker run -d --name "$pg" --memory 3g --memory-swap 3g -e POSTGRES_PASSWORD=test -e POSTGRES_USER=admin \
      -e POSTGRES_DB=admin -p 127.0.0.1::5432 --tmpfs /var/lib/postgresql:rw,size=2g postgres:18 \
      -c fsync=off -c synchronous_commit=off -c full_page_writes=off -c max_connections=400 >/dev/null ||
      { warn "could not start $pg"; return 0; }
  fi
  if ! docker start "$rd" >/dev/null 2>&1; then
    docker rm -f "$rd" >/dev/null 2>&1
    docker run -d --name "$rd" --memory 256m -p 127.0.0.1::6379 redis:8-alpine >/dev/null ||
      { warn "could not start $rd"; return 0; }
  fi
  until docker exec "$pg" pg_isready -U admin -d admin >/dev/null 2>&1; do
    tries=$((tries + 1))
    [ "$tries" -le 60 ] || { warn "$pg did not become ready in 60 s"; return 0; }
    sleep 1
  done
  pg_port="$(docker port "$pg" 5432/tcp | head -n1 | sed 's/.*://')"
  rd_port="$(docker port "$rd" 6379/tcp | head -n1 | sed 's/.*://')"
  export DATABASE_URL="postgres://admin:test@127.0.0.1:${pg_port}/admin"
  export TEST_DATABASE_URL="$DATABASE_URL"
  export TEST_REDIS_URL="redis://127.0.0.1:${rd_port}/8"
  export REDIS_URL="$TEST_REDIS_URL"
  export APP_ENCRYPTION_KEY="${APP_ENCRYPTION_KEY:-$(openssl rand -base64 32)}"
  if ! pnpm --filter @squad/db migrate >/dev/null 2>&1; then
    fail_step "test-db migration" "pnpm --filter @squad/db migrate failed against $pg — run it by hand to see the error"
    unset DATABASE_URL TEST_DATABASE_URL TEST_REDIS_URL REDIS_URL
  fi
}

provision_db() {
  if [ -n "${DATABASE_URL:-}" ]; then
    if ! db_reachable "$DATABASE_URL"; then
      warn "The exported DATABASE_URL does not answer — is the database running? Treating it as no database."
      unset DATABASE_URL TEST_DATABASE_URL
      return
    fi
    # The API harness reads TEST_DATABASE_URL; left unset it would not follow
    # the exported database.
    export TEST_DATABASE_URL="${TEST_DATABASE_URL:-$DATABASE_URL}"
    return
  fi
  if [ ! -f .env ]; then
    provision_container_db
    return
  fi

  if docker ps >/dev/null 2>&1; then
    # One database per worktree, kept between pushes: a push applies only the
    # migrations that are new since the previous one, and parallel pushes from
    # different worktrees never share a database.
    local slug
    slug="prepush_$(basename "$PWD" | cut -c1-40)"
    echo "… provisioning this worktree's test DB via scripts/new-test-db.sh $slug"
    eval "$(bash scripts/new-test-db.sh "$slug")" ||
      warn "scripts/new-test-db.sh $slug failed — its error is printed above"
  fi

  # scripts/new-test-db.sh drives `docker exec`, so the block above only fires
  # when the stack runs in Docker. A native Postgres on 127.0.0.1:5432 serves
  # equally well, so fall back to it rather than skipping the suites.
  if [ -z "${DATABASE_URL:-}" ] && command -v psql >/dev/null 2>&1; then
    _pw="$(sed -n 's/^POSTGRES_PASSWORD=//p' .env | head -n1 | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'\$//")"
    if [ -n "$_pw" ] && PGPASSWORD="$_pw" psql -h 127.0.0.1 -U admin -d postgres -tAc 'SELECT 1' >/dev/null 2>&1; then
      _db="test_prepush_$$"
      echo "… provisioning an isolated test DB on the native Postgres ($_db)"
      if PGPASSWORD="$_pw" psql -h 127.0.0.1 -U admin -d postgres -q -c "CREATE DATABASE \"$_db\"" >/dev/null 2>&1; then
        export DATABASE_URL="postgres://admin:${_pw}@127.0.0.1:5432/${_db}"
        export TEST_DATABASE_URL="$DATABASE_URL"
        trap 'PGPASSWORD="$_pw" psql -h 127.0.0.1 -U admin -d postgres -q -c "DROP DATABASE IF EXISTS \"$_db\" WITH (FORCE)" >/dev/null 2>&1 || true' EXIT
        if ! pnpm --filter @squad/db migrate >/dev/null 2>&1; then
          # A swallowed migration failure used to leave the DB-backed suites
          # running against an empty/partial schema and failing with
          # confusing unrelated errors instead of a clear message here.
          fail_step "native test-db migration" "pnpm --filter @squad/db migrate failed against ${_db} — run it by hand to see the error"
          unset DATABASE_URL TEST_DATABASE_URL
        fi
      fi
    fi
  fi
}

no_db_hint() {
  warn "No database for the DB-backed suites. Start the local stack (docker compose up -d postgres redis)"
  warn "or export DATABASE_URL/TEST_DATABASE_URL (eval \"\$(bash scripts/new-test-db.sh <slug>)\"),"
  warn "then push again. The push is blocked because these suites apply to this diff (bypass: --no-verify)."
}

# A package counts as DB-backed when its tests, test helpers or vitest config
# read a database or Redis URL; such suites fail or skip without one.
DB_ENV_PATTERN='(DATABASE|REDIS)_URL'
is_db_backed() { # <package dir>
  # A worker's contract test only imports apps/workers/test/_shared/contract, which is what reads
  # the Redis and Postgres URLs, so the contract test itself never names them.
  grep -rqsE "$DB_ENV_PATTERN|_shared/contract" "$1/test" "$1/tests" "$1"/vitest.config.* ||
    grep -rqsE --include='*.test.*' "$DB_ENV_PATTERN" "$1/src"
}

run_changed() {
  local base listing changed_files name dir file
  local -a plain=() db_backed=() api_tests=() filters=()
  local api_changed=0 scripts_changed=0 scripts_ts_changed=0 db_ready=0

  if ! base="$(git merge-base origin/dev HEAD 2>/dev/null)"; then
    fail_step "changes since origin/dev" "no merge base with origin/dev; run: git fetch origin dev"
    return
  fi

  if ! listing="$(pnpm -s turbo ls --filter="[$base]" --output=json 2>/dev/null |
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

    while IFS=$'\t' read -r name dir; do
      [ -n "$name" ] || continue
      if [ "$name" = "@squad/api" ]; then
        api_changed=1
      elif is_db_backed "$dir"; then
        db_backed+=("$name")
      else
        plain+=("$name")
      fi
    done <<<"$listing"
  fi

  while IFS= read -r file; do
    case "$file" in
      apps/api/*.test.ts | apps/api/*.test.tsx) api_tests+=("${file#apps/api/}") ;;
      scripts/* | infrastructure/* | .github/*) scripts_changed=1 ;;
    esac
    case "$file" in
      scripts/*.ts | scripts/tsconfig.json) scripts_ts_changed=1 ;;
    esac
  done <<<"$changed_files"

  # The scripts program is no workspace package, so the turbo typecheck above
  # never covers it; it needs no database and resolves @squad/* to src.
  if [ "$scripts_ts_changed" = 1 ]; then
    run_step "scripts typecheck" pnpm typecheck:scripts
  fi

  if [ ${#db_backed[@]} -gt 0 ] || [ "$api_changed" = 1 ] || [ ${#api_tests[@]} -gt 0 ] || [ "$scripts_changed" = 1 ]; then
    if ensure_db; then db_ready=1; else no_db_hint; fi
  fi

  for name in ${plain[@]+"${plain[@]}"}; do filters+=("--filter=$name"); done
  if [ ${#db_backed[@]} -gt 0 ]; then
    if [ "$db_ready" = 1 ]; then
      for name in "${db_backed[@]}"; do filters+=("--filter=$name"); done
    else
      fail_step "DB-backed package tests" "no database: ${db_backed[*]}"
    fi
  fi
  if [ ${#filters[@]} -gt 0 ]; then
    run_step "package tests (changed since origin/dev)" pnpm turbo run test \
      --concurrency="${PREPUSH_TURBO_CONCURRENCY:-2}" "${filters[@]}"
  elif [ -n "$listing" ] && [ ${#db_backed[@]} -eq 0 ]; then
    skip_step "package tests" "no changed package besides @squad/api"
  fi

  if [ "$db_ready" = 1 ] && [ ${#api_tests[@]} -gt 0 ]; then
    run_step "api tests (changed test files)" \
      pnpm --filter @squad/api exec vitest run --passWithNoTests "${api_tests[@]}"
  elif [ "$db_ready" = 1 ] && [ "$api_changed" = 1 ]; then
    # A database is up but no api test file changed (an api source change, or a root manifest
    # change that makes turbo list every package): run the service-free set; ci runs the
    # DB-backed suite in full.
    run_step "api tests (service-free set)" pnpm --filter @squad/api test:unit
  elif [ "$api_changed" = 1 ] || [ ${#api_tests[@]} -gt 0 ]; then
    # Without a database only the service-free half of the API suite can run.
    # It runs in full rather than file by file because a change anywhere in
    # apps/api can break it (the source-reading guards in particular), and it is
    # cheap enough for that.
    run_step "api tests (service-free set)" pnpm --filter @squad/api test:unit
    fail_step "api DB-backed tests" "no database${api_tests[*]:+: ${api_tests[*]}}"
  fi

  if [ "$scripts_changed" = 0 ]; then
    # The full suite is not worth a database for a diff outside scripts/,
    # infrastructure/ and .github/, but three of its suites read the whole tree
    # (undocumented process.env reads, undeclared runtime imports, workspace
    # policy), and the stand deploy runs no tests: without them such a change
    # first fails in master ci. They need no database.
    if [ -n "$changed_files" ]; then
      run_step "tree-wide script guards" pnpm exec tsx --test \
        scripts/env-docs.test.ts scripts/images.test.ts scripts/toolchain.test.ts
    fi
  elif [ "$db_ready" = 1 ]; then
    run_step "operations and verification script tests" pnpm test:scripts
  else
    fail_step "operations and verification script tests" "no database"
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
  if ensure_db; then
    run_step "operations and verification script tests" pnpm test:scripts
    run_step "tests (full coverage)" pnpm test:cov
  else
    fail_step "tests" "no DATABASE_URL and could not auto-provision"
    echo "   Start the local stack (docker compose up -d postgres redis), run a native Postgres"
    echo "   on 127.0.0.1:5432 with the .env password, and/or set DATABASE_URL,"
    echo "   or run: eval \"\$(bash scripts/new-test-db.sh <slug>)\"  then push again."
    echo "   (Bypass in an emergency with: git push --no-verify)"
  fi
  run_step "mutation tests (full)" pnpm turbo run test:mutation
}

printf '\033[1m=== [checklist] fetch origin dev ===\033[0m\n'
git fetch -q origin dev || warn "could not fetch origin dev — comparing against the local origin/dev ref"

if [ "${FULL:-0}" = "1" ]; then
  run_full
else
  run_step "biome" pnpm exec biome check apps packages scripts infrastructure/docker/rnsquadjs --error-on-warnings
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
