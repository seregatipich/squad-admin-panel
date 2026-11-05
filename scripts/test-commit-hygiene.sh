#!/usr/bin/env bash
# test-commit-hygiene.sh — contract of scripts/commit-hygiene.sh on throwaway repositories with real
# git: unfinished commits, several state-only commits, a state-only push and the pushes it must not
# touch (work branches, the master promotion, a mixed push, the handoff escape hatch).
#
# Run locally or in CI: `bash scripts/test-commit-hygiene.sh`. Exits non-zero on any failure.
set -uo pipefail
export LEFTHOOK=0

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
HYGIENE="$SCRIPT_DIR/commit-hygiene.sh"
ZERO=0000000000000000000000000000000000000000

TMP=$(mktemp -d "${TMPDIR:-/tmp}/commit-hygiene-test.XXXXXX")
trap 'rm -rf "$TMP"' EXIT
PASS=0
FAIL=0

git_q() { git -c user.name=t -c user.email=t@t "$@" >/dev/null 2>&1; }

# A repository whose origin/dev is one commit; `commit <file> <subject>` adds a commit touching <file>.
REPO="$TMP/repo"
git init -q -b dev "$REPO"
cd "$REPO" || exit 1
mkdir -p docs/development/remediation src
echo base >src/base.ts
git_q add -A && git_q commit -m "chore: base"
git_q update-ref refs/remotes/origin/dev HEAD
BASE=$(git rev-parse HEAD)

commit() { # <file> <subject>
  mkdir -p "$(dirname "$1")"
  echo "$2 $RANDOM" >>"$1"
  git_q add -A && git_q commit -m "$2"
}
reset_to_base() { git_q reset -q --hard "$BASE"; }

# check <name> <expected exit> <expected output fragment or ""> <remote ref> [env assignments...]
check() {
  local name=$1 want=$2 fragment=$3 remote_ref=$4 out status
  shift 4
  out=$(printf 'HEAD %s %s %s\n' "$(git rev-parse HEAD)" "$remote_ref" "$BASE" | env "$@" bash "$HYGIENE" 2>&1)
  status=$?
  if [ "$status" = "$want" ] && { [ -z "$fragment" ] || grep -qF -- "$fragment" <<<"$out"; }; then
    PASS=$((PASS + 1)); echo "  ok   $name"
  else
    FAIL=$((FAIL + 1)); echo "  FAIL $name (exit $status, wanted $want; fragment '$fragment')"; printf '%s\n' "$out" | sed 's/^/       /'
  fi
}

echo "commit-hygiene:"

reset_to_base; commit src/a.ts "feat(api): a"
check "an ordinary code commit passes" 0 "" refs/heads/dev

reset_to_base; commit src/a.ts "fixup! feat(api): a"
check "a fixup! commit is refused" 1 "unfinished commits" refs/heads/dev

reset_to_base; commit src/a.ts "squash! feat(api): a"
check "a squash! commit is refused" 1 "unfinished commits" refs/heads/dev

reset_to_base; commit src/a.ts "WIP"
check "a wip commit is refused" 1 "unfinished commits" refs/heads/dev

reset_to_base; commit src/a.ts "feat(web): wipe the cache"
check "a subject that merely starts with wip letters passes" 0 "" refs/heads/dev

reset_to_base; commit src/a.ts "feat(api): a"; commit docs/development/remediation/tasks.json "chore(remediation): T1 budget"
check "code plus one state commit passes" 0 "" refs/heads/dev

reset_to_base; commit src/a.ts "feat(api): a"
commit docs/development/remediation/tasks.json "chore(remediation): T1 budget"
commit docs/development/remediation/progress.md "chore(remediation): T1 approved"
check "two state commits are refused" 1 "record the state in one commit" refs/heads/dev

reset_to_base; commit docs/development/remediation/tasks.json "chore(remediation): T1 budget"
check "a state-only push is refused" 1 "changes only docs/development/remediation/" refs/heads/dev

reset_to_base; commit docs/development/remediation/tasks.json "chore(remediation): T1 budget"
check "the handoff escape hatch allows a state-only push" 0 "" refs/heads/dev COMMIT_HYGIENE_ALLOW_STATE_ONLY=1

reset_to_base
mkdir -p src docs/development/remediation/briefs
echo y >src/b.ts; echo z >docs/development/remediation/briefs/T2.md
git_q add -A && git_q commit -m "docs(remediation): brief and code"
check "a commit that also changes code is not a state commit" 0 "" refs/heads/dev

reset_to_base; commit src/a.ts "fixup! feat(api): a"
check "a work-branch push is not checked" 0 "" refs/heads/feature/x
check "the master promotion is not checked" 0 "" refs/heads/master

reset_to_base; commit src/a.ts "fixup! feat(api): a"
out=$(printf 'refs/heads/dev %s refs/heads/dev %s\n' "$ZERO" "$BASE" | bash "$HYGIENE" 2>&1); status=$?
if [ "$status" = 0 ]; then PASS=$((PASS + 1)); echo "  ok   deleting dev is not checked"; else FAIL=$((FAIL + 1)); echo "  FAIL deleting dev is not checked"; fi

reset_to_base; commit src/a.ts "fixup! feat(api): a"
out=$(printf 'HEAD %s refs/heads/dev %s\n' "$(git rev-parse HEAD)" "$ZERO" | bash "$HYGIENE" 2>&1); status=$?
if [ "$status" = 1 ] && grep -qF "unfinished commits" <<<"$out"; then PASS=$((PASS + 1)); echo "  ok   a new remote dev is measured from origin/dev"; else FAIL=$((FAIL + 1)); echo "  FAIL a new remote dev is measured from origin/dev"; printf '%s\n' "$out"; fi

reset_to_base
git_q checkout -q -b side; commit src/s.ts "feat(api): s"; git_q checkout -q dev
git_q merge --no-ff -m "Merge side into dev" side
check "a merge commit is not judged by its subject" 0 "" refs/heads/dev

echo "commit-hygiene: $PASS passed, $FAIL failed"
[ "$FAIL" = 0 ]
