#!/usr/bin/env bash
# test-pre-push-checklist.sh — regression suite for the local git hooks with
# real git and gitleaks (scripts/pre-push-checklist.test.ts covers the rest of
# scripts/pre-push-checklist.sh with shims).
#
#   A/B. The checklist's real, extracted `gitleaks git ...` invocation
#        ignores a secret already merged into dev (outside the range a later
#        branch pushes) but still catches a new one within the pushed range.
#   C.   The real checklist measures changes from the merge base with
#        origin/dev: work that landed on dev after the branch forked selects
#        no tests, the branch's own api test file does.
#   D.   lefthook's pre-commit gitleaks command blocks a staged secret and
#        passes a clean change.
#
# Run locally or in CI: `bash scripts/test-pre-push-checklist.sh`. Exits
# non-zero on any failure.

set -uo pipefail

# Fixture repos must not trigger the developer's own git hooks.
export LEFTHOOK=0

# This test's own subject is a gitleaks invocation, so unlike the production
# checklist's best-effort skip, it must not silently no-op when gitleaks is
# missing — that would prove nothing.
command -v gitleaks >/dev/null 2>&1 || {
  echo "test-pre-push-checklist: gitleaks is not installed / not on PATH" >&2
  exit 1
}

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
REPO_ROOT=$(cd "$SCRIPT_DIR/.." && pwd)
CHECKLIST="$REPO_ROOT/scripts/pre-push-checklist.sh"

# Extract the real, current production command rather than hand-copying it,
# so this test always exercises what actually ships, not a duplicate that can
# drift out of sync.
gitleaks_cmd=$(grep -o 'gitleaks git .*' "$CHECKLIST")
if [ -z "$gitleaks_cmd" ]; then
  echo "test-pre-push-checklist: could not extract a 'gitleaks git ...' invocation from $CHECKLIST" >&2
  exit 1
fi

git_q() { git "$@" >/dev/null 2>&1; }

TMP=$(mktemp -d "${TMPDIR:-/tmp}/pre-push-checklist-test.XXXXXX")
trap 'rm -rf "$TMP"' EXIT

PASS=0
FAIL=0

# --- fixture repo -------------------------------------------------------
# master --- dev (ahead of master) --- feature/old-secret (merged into dev,
# carries a leaked-looking AWS key) --- feature/clean (branched off dev AFTER
# that merge, no secret of its own). Bare origin with dev + feature/clean
# pushed, so origin/dev resolves locally without a separate fetch.
REPO="$TMP/repo"
ORIGIN="$TMP/origin.git"
git init -q --bare "$ORIGIN"
git init -q -b master "$REPO"
cd "$REPO" || exit 1
git config user.email guard-test@example.com
git config user.name "guard test"
echo one >file && git add file && git_q commit -m "root"

git_q branch dev
git_q switch dev
echo two >>file && git add file && git_q commit -m "dev work"

git_q switch -c feature/old-secret
# Split so this test script's own committed text never contains the
# contiguous AWS-key-shaped string — otherwise gitleaks would flag this
# fixture-building line itself, in every future scan of this repo's history.
# The concatenation still writes the intact fixture value to secret.txt.
old_secret_p1="AKIA"
old_secret_p2="ABCDEFGHIJKLMNOP"
echo "AWS_KEY=${old_secret_p1}${old_secret_p2}" >secret.txt
git add secret.txt
git_q commit -m "add secret.txt"

git_q switch dev
git_q merge --no-ff feature/old-secret -m "merge feature/old-secret"

git_q switch -c feature/clean
echo "clean work" >>file && git add file && git_q commit -m "clean work"

git remote add origin "$ORIGIN"
git_q push origin dev feature/clean

# The extracted command's --config flag is relative to cwd.
mkdir -p "$REPO/.github" && cp "$REPO_ROOT/.github/gitleaks.toml" "$REPO/.github/gitleaks.toml"

# --- Test A: scoped push excludes an already-merged historical secret -------
out=$(eval "$gitleaks_cmd" 2>&1)
rc=$?
if [ "$rc" -eq 0 ]; then
  PASS=$((PASS + 1))
else
  FAIL=$((FAIL + 1))
  echo "FAIL: scoped push excludes an already-merged historical secret"
  echo "      expected rc=0 got rc=$rc"
  echo "      command: $gitleaks_cmd"
  echo "      output:"
  echo "$out"
fi

# --- Test B: scoped push still catches a secret introduced within range -----
# Same split-literal rationale as feature/old-secret's secret.txt above.
new_secret_p1="AKIA"
new_secret_p2="ZYXWVUTSRQPONMLK"
echo "AWS_KEY=${new_secret_p1}${new_secret_p2}" >secret2.txt
git add secret2.txt
git_q commit -m "add secret2.txt"

out=$(eval "$gitleaks_cmd" 2>&1)
rc=$?
if [ "$rc" -eq 1 ]; then
  PASS=$((PASS + 1))
else
  FAIL=$((FAIL + 1))
  echo "FAIL: scoped push still catches a secret introduced within the pushed range"
  echo "      expected rc=1 got rc=$rc"
  echo "      command: $gitleaks_cmd"
  echo "      output:"
  echo "$out"
fi

# --- Test C: changes are measured from the merge base with origin/dev -----
# dev moves on after feature/branch-work forks: it edits a script and an api
# test file that both exist at the fork point. Measured from the origin/dev tip
# those edits would count as the branch's changes; measured from the merge
# base only the branch's own api test file is selected, and test:scripts does
# not run. pnpm is a logging shim that lists @squad/api as the changed package;
# git, node and gitleaks are real.
MB_REPO="$TMP/merge-base"
MB_ORIGIN="$TMP/merge-base-origin.git"
SHIMS="$TMP/shims"
PNPM_LOG="$TMP/pnpm.log"
mkdir -p "$SHIMS"
cat >"$SHIMS/pnpm" <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$PNPM_LOG"
case "$*" in
  "-s turbo ls "*) printf '%s\n' '{"packages":{"count":1,"items":[{"name":"@squad/api","path":"apps/api"}]}}' ;;
esac
exit 0
SH
chmod +x "$SHIMS/pnpm"

git init -q --bare "$MB_ORIGIN"
git init -q -b dev "$MB_REPO"
cd "$MB_REPO" || exit 1
git config user.email guard-test@example.com
git config user.name "guard test"
mkdir -p scripts apps/api/test
cp "$CHECKLIST" scripts/pre-push-checklist.sh
mkdir -p .github && cp "$REPO_ROOT/.github/gitleaks.toml" .github/gitleaks.toml
echo "echo shared" >scripts/shared.sh
echo "it('is shared', () => {});" >apps/api/test/shared.test.ts
git add -A && git_q commit -m "base"
git remote add origin "$MB_ORIGIN"
git_q push origin dev
merge_base=$(git rev-parse HEAD)

git_q switch -c feature/branch-work
echo "it('works', () => {});" >apps/api/test/branch.test.ts
git add -A && git_q commit -m "branch work"

git_q switch dev
echo "echo changed on dev" >scripts/shared.sh
echo "it('changed on dev', () => {});" >apps/api/test/shared.test.ts
git add -A && git_q commit -m "dev moves on"
git_q push origin dev
git_q switch feature/branch-work

# The checklist probes an exported DATABASE_URL before trusting it, so the URL
# must name a port that accepts connections.
PORT_FILE="$TMP/database-port"
node -e '
  const server = require("node:net").createServer((socket) => socket.destroy());
  server.listen(0, "127.0.0.1", () => {
    require("node:fs").writeFileSync(process.argv[1], String(server.address().port));
  });
' "$PORT_FILE" &
DB_LISTENER=$!
for _ in $(seq 1 50); do [ -s "$PORT_FILE" ] && break; sleep 0.1; done
DB_URL="postgres://admin@127.0.0.1:$(cat "$PORT_FILE")/merge-base-test"

# A lock of its own: the host-wide default is held by the checklist of the push
# that runs this test (a deadlock until its 30-min wait gives up), and in CI it
# can be a file another user created.
out=$(PATH="$SHIMS:$PATH" PNPM_LOG="$PNPM_LOG" FULL='' \
  PREPUSH_LOCK="$TMP/prepush.lock" PREPUSH_LOCK_HELD='' \
  DATABASE_URL="$DB_URL" TEST_DATABASE_URL="$DB_URL" \
  bash scripts/pre-push-checklist.sh 2>&1)
rc=$?
kill "$DB_LISTENER" 2>/dev/null
if [ "$rc" -eq 0 ] &&
  grep -qxF -- "-s turbo ls --filter=[$merge_base] --output=json" "$PNPM_LOG" &&
  grep -qxF -- "turbo run typecheck --filter=...[$merge_base]" "$PNPM_LOG" &&
  grep -qxF -- "--filter @squad/api exec vitest run --passWithNoTests test/branch.test.ts" "$PNPM_LOG" &&
  ! grep -qx "test:scripts" "$PNPM_LOG"; then
  PASS=$((PASS + 1))
else
  FAIL=$((FAIL + 1))
  echo "FAIL: changes are measured from the merge base with origin/dev"
  echo "      expected rc=0 got rc=$rc; merge base $merge_base"
  echo "      pnpm calls:"
  sed 's/^/        /' "$PNPM_LOG"
  echo "      output:"
  echo "$out"
fi

# --- Test D: pre-commit blocks a staged secret ---------------------------
protect_cmd=$(grep -o 'gitleaks protect .*' "$REPO_ROOT/lefthook.yml")
if [ -z "$protect_cmd" ]; then
  echo "test-pre-push-checklist: could not extract a 'gitleaks protect ...' invocation from lefthook.yml" >&2
  exit 1
fi
PC_REPO="$TMP/pre-commit"
git init -q "$PC_REPO"
cd "$PC_REPO" || exit 1
mkdir -p .github && cp "$REPO_ROOT/.github/gitleaks.toml" .github/gitleaks.toml
# Same split-literal rationale as feature/old-secret's secret.txt above.
staged_p1="AKIA"
staged_p2="QRSTUVWXYZABCDEF"
echo "AWS_KEY=${staged_p1}${staged_p2}" >staged-secret.txt
git add staged-secret.txt
out=$(eval "$protect_cmd" 2>&1)
rc=$?
if [ "$rc" -ne 0 ]; then
  PASS=$((PASS + 1))
else
  FAIL=$((FAIL + 1))
  echo "FAIL: pre-commit gitleaks blocks a staged secret"
  echo "      expected a non-zero rc, got rc=$rc"
  echo "      command: $protect_cmd"
  echo "$out"
fi

git rm -q --cached staged-secret.txt
echo "nothing secret" >notes.txt
git add notes.txt
out=$(eval "$protect_cmd" 2>&1)
rc=$?
if [ "$rc" -eq 0 ]; then
  PASS=$((PASS + 1))
else
  FAIL=$((FAIL + 1))
  echo "FAIL: pre-commit gitleaks passes a clean staged change"
  echo "      expected rc=0 got rc=$rc"
  echo "      command: $protect_cmd"
  echo "$out"
fi

echo
echo "test-pre-push-checklist: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
