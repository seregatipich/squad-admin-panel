#!/usr/bin/env bash
# test-git-guard.sh — test suite for scripts/git-guard.sh.
#
# Builds throwaway git repositories under a temp directory and asserts the
# guard's allow/deny decision for every rule in the branch model. Run locally
# (bash 3.2+) or in CI: `bash scripts/test-git-guard.sh`. Exits non-zero on
# any failure.

set -u

# Fixture repos must not trigger the developer's own git hooks.
export LEFTHOOK=0

GUARD=$(cd "$(dirname "$0")" && pwd)/git-guard.sh
TMP=$(mktemp -d "${TMPDIR:-/tmp}/git-guard-test.XXXXXX")
trap 'rm -rf "$TMP"' EXIT

PASS=0
FAIL=0

# assert <expected: allow|deny> <description> -- <guard args...>
assert() {
  local expected=$1 desc=$2
  shift 3
  local out rc
  out=$("$GUARD" "$@" 2>&1)
  rc=$?
  local got="allow"
  [ $rc -eq 2 ] && got="deny"
  if [ $rc -ne 0 ] && [ $rc -ne 2 ]; then
    got="error($rc)"
  fi
  if [ "$got" = "$expected" ]; then
    PASS=$((PASS + 1))
  else
    FAIL=$((FAIL + 1))
    echo "FAIL: $desc"
    echo "      expected=$expected got=$got"
    echo "      guard output: $out"
  fi
}

# assert_push <expected> <description> <stdin refspec line>
assert_push() {
  local expected=$1 desc=$2 line=$3
  local out rc
  out=$(echo "$line" | "$GUARD" check-push origin git@example.com:repo.git 2>&1)
  rc=$?
  local got="allow"
  [ $rc -eq 2 ] && got="deny"
  if [ "$got" = "$expected" ]; then
    PASS=$((PASS + 1))
  else
    FAIL=$((FAIL + 1))
    echo "FAIL: $desc"
    echo "      expected=$expected got=$got"
    echo "      guard output: $out"
  fi
}

git_q() { git "$@" >/dev/null 2>&1; }

# --- fixture repo -----------------------------------------------------------
# master --- dev (ahead of master) --- feature/x (on dev) ; stray branch off
# master with a commit NOT reachable from dev; bare origin with master+dev.
REPO="$TMP/repo"
ORIGIN="$TMP/origin.git"
git init -q --bare "$ORIGIN"
git init -q -b master "$REPO"
cd "$REPO"
git config user.email guard-test@example.com
git config user.name "guard test"
echo one >file && git add file && git_q commit -m "root"
git_q branch dev
git_q switch dev
echo two >>file && git add file && git_q commit -m "dev work"
git_q switch -c feature/x
echo three >>file && git add file && git_q commit -m "feature work"
git_q switch master
git_q branch stray master
git_q switch stray
echo rogue >rogue && git add rogue && git_q commit -m "not via dev"
git_q switch feature/x
git remote add origin "$ORIGIN"
git_q push origin master dev

# The guard scopes check-command to the repository it is installed in
# (located via its own path), so run the fixture against a copy installed
# into the fixture repo — exactly how it ships in real checkouts.
mkdir -p "$REPO/scripts"
cp "$GUARD" "$REPO/scripts/git-guard.sh"
GUARD="$REPO/scripts/git-guard.sh"

# A second, foreign repository: the guard must not police it.
OTHER="$TMP/other"
git init -q -b master "$OTHER"
git -C "$OTHER" config user.email guard-test@example.com
git -C "$OTHER" config user.name "guard test"
git -C "$OTHER" commit -q --allow-empty -m root

DEV_SHA=$(git rev-parse dev)
STRAY_SHA=$(git rev-parse stray)
MASTER_SHA=$(git rev-parse master)
ZERO="0000000000000000000000000000000000000000"

# --- check-command: pass-through -------------------------------------------
assert allow "non-git command" -- check-command "ls -la && pnpm test"
assert allow "git status" -- check-command "git status"
assert allow "git log on master history" -- check-command "git log master"

# --- check-command: main-branch ban -----------------------------------------
assert deny "checkout -b main" -- check-command "git checkout -b main"
assert deny "switch -c main" -- check-command "git switch -c main"
assert deny "switch -C main" -- check-command "git switch -C main"
assert deny "branch main" -- check-command "git branch main"
assert deny "branch rename to main" -- check-command "git branch -m main"
assert deny "branch move onto main" -- check-command "git branch -M old main"
assert deny "branch copy onto main" -- check-command "git branch -C old main"
assert deny "checkout bare main" -- check-command "git checkout main"
# Read-only `git branch` query forms must NOT be blocked just because they name main.
assert allow "branch --list main is read-only" -- check-command "git branch --list main"
assert allow "branch -a listing" -- check-command "git branch -a"
assert allow "branch --contains HEAD" -- check-command "git branch --contains HEAD"
assert allow "branch -vv verbose list" -- check-command "git branch -vv"
assert deny "push new main" -- check-command "git push origin main"
assert deny "push refspec to main" -- check-command "git push origin dev:main"
assert deny "push HEAD to refs/heads/main" -- check-command "git push origin HEAD:refs/heads/main"
assert deny "track origin/main" -- check-command "git checkout --track origin/main"
assert allow "delete local main is fine" -- check-command "git branch -D main"
assert allow "branch named mainline is fine" -- check-command "git switch -c feature/mainline"

# --- check-command: commits on protected branches ---------------------------
git_q switch master
assert deny "commit on master" -- check-command "git commit -m x"
assert deny "commit on master inside compound" -- check-command "git add . && git commit -m x"
assert deny "commit on master with env prefix" -- check-command "GIT_AUTHOR_NAME=x git commit -m x"
git_q switch dev
assert deny "commit on dev" -- check-command "git commit -m x"
git rev-parse feature/x >"$(git rev-parse --git-dir)/MERGE_HEAD"
assert allow "commit on dev mid-merge" -- check-command "git commit -m x"
rm "$(git rev-parse --git-dir)/MERGE_HEAD"
git_q switch feature/x
assert allow "commit on work branch" -- check-command "git commit -m x"

# --- check-command: wrapper-prefix bypasses (#1278) --------------------------
git_q switch master
assert deny "commit on master via env prefix" -- check-command "env git commit -m x"
assert deny "commit on master via sudo prefix" -- check-command "sudo git commit -m x"
assert deny "commit on master via env with -i and vars" -- check-command "env -i FOO=bar git commit -m x"
assert deny "commit on master via bash -c" -- check-command "bash -c 'git commit -m x'"
assert deny "commit on master via sh -c double-quoted" -- check-command "sh -c \"git commit -m x\""
assert deny "commit on master via time prefix" -- check-command "time git commit -m x"
assert deny "commit on master via nohup prefix" -- check-command "nohup git commit -m x"
assert deny "commit on master via absolute git path" -- check-command "/usr/bin/git commit -m x"
git_q switch feature/x

# cd into the fixture repo with a quoted path must still be policed as this
# repo, not silently treated as "unknown target".
assert deny "cd with double-quoted path then push to main" -- check-command "cd \"$REPO\" && git -C \"$REPO\" push origin feature/x:main"

# --no-verify must not bypass the master/dev push checks.
assert deny "push master with --no-verify" -- check-command "git push --no-verify origin feature/x:master"
assert deny "push dev with --no-verify" -- check-command "git push --no-verify origin dev"
git_q switch master
assert deny "push current branch master with --no-verify" -- check-command "git push --no-verify"
git_q switch feature/x

# --- check-command: branch creation source ----------------------------------
assert deny "new branch from master" -- check-command "git switch -c feature/y master"
assert deny "new branch from origin/master" -- check-command "git checkout -b feature/y origin/master"
assert allow "new branch from origin/dev" -- check-command "git switch -c feature/y origin/dev"
assert deny "branch <new> master" -- check-command "git branch feature/y master"
git_q switch master
assert deny "switch -c while on master" -- check-command "git switch -c feature/y"
git_q switch dev
assert allow "switch -c while on dev" -- check-command "git switch -c feature/y"

# --- check-command: merges ---------------------------------------------------
git_q switch master
assert deny "merge work branch into master" -- check-command "git merge --no-ff feature/x"
assert allow "merge dev into master" -- check-command "git merge dev"
git_q switch dev
assert allow "merge work branch into dev" -- check-command "git merge --no-ff feature/x"
assert deny "merge main anywhere" -- check-command "git merge main"
git_q switch feature/x

# --- check-command: pushes ---------------------------------------------------
assert deny "push stray sha to master" -- check-command "git push origin stray:master"
assert allow "push dev to master (promotion source reachable)" -- check-command "git push origin dev:master"
assert allow "ff promotion via origin/dev refspec" -- check-command "git push origin origin/dev:master"
assert allow "push work branch" -- check-command "git push origin feature/x"
assert allow "push dev" -- check-command "git push origin dev"
assert deny "force push master" -- check-command "git push --force origin master"
assert deny "force push dev" -- check-command "git push -f origin dev"
assert deny "plus-refspec force to master" -- check-command "git push origin +stray:master"
assert allow "force push own work branch" -- check-command "git push --force origin feature/x"
assert deny "delete remote dev" -- check-command "git push origin --delete dev"
assert deny "delete remote master via refspec" -- check-command "git push origin :master"
assert deny "push --all" -- check-command "git push --all origin"
assert deny "push --mirror" -- check-command "git push --mirror origin"

# push with no refspec: destination is the current branch
git_q switch master
assert allow "bare push on master at dev-reachable sha" -- check-command "git push origin"
echo drift >>file && git add file && git_q commit -m "master drift"
assert deny "bare push on master ahead of dev" -- check-command "git push"
git_q reset --hard "$MASTER_SHA"
git_q switch feature/x

# Symbolic refspecs (HEAD, @) push to the current branch and must be resolved
# before the protected-branch rules are matched (#48, finding 1194).
git_q switch dev
assert deny "force push HEAD while on dev" -- check-command "git push -f origin HEAD"
assert deny "force push @ while on dev" -- check-command "git push --force origin @"
assert deny "plus-refspec +HEAD while on dev" -- check-command "git push origin +HEAD"
assert deny "plus-refspec +@ while on dev" -- check-command "git push origin +@"
assert allow "plain push HEAD while on dev" -- check-command "git push origin HEAD"
git_q switch master
echo drift >>file && git add file && git_q commit -m "master drift"
assert deny "push HEAD on master ahead of dev" -- check-command "git push origin HEAD"
assert deny "push @ on master ahead of dev" -- check-command "git push origin @"
git_q reset --hard "$MASTER_SHA"
assert allow "push HEAD on master at dev-reachable sha" -- check-command "git push origin HEAD"
git_q switch feature/x
assert allow "force push HEAD on work branch" -- check-command "git push -f origin HEAD"

# --- check-command: scoped to this repository --------------------------------
git_q switch master
assert allow "commit in a foreign repo via cd" -- check-command "cd $OTHER && git commit -m x"
assert allow "commit in a foreign repo via -C" -- check-command "git -C $OTHER commit -m x"
assert allow "main branch in a foreign repo" -- check-command "git -C $OTHER checkout -b main"
assert allow "commit after cd to a dynamic dir" -- check-command 'cd "$(mktemp -d)" && git commit -m x'
assert deny "commit after cd within this repo" -- check-command "cd . && git commit -m x"
git_q worktree add "$TMP/wt" dev
assert deny "commit on dev in a worktree of this repo" -- check-command "cd $TMP/wt && git commit -m x"
git_q worktree remove "$TMP/wt"
git_q switch feature/x

# --- check-commit (lefthook pre-commit) --------------------------------------
git_q switch master
assert deny "check-commit on master" -- check-commit
git_q switch dev
assert deny "check-commit on dev" -- check-commit
git rev-parse feature/x >"$(git rev-parse --git-dir)/MERGE_HEAD"
assert allow "check-commit on dev mid-merge" -- check-commit
rm "$(git rev-parse --git-dir)/MERGE_HEAD"
git_q switch feature/x
assert allow "check-commit on work branch" -- check-commit

# --- check-push (lefthook pre-push) ------------------------------------------
assert_push deny "pre-push: any main ref" "refs/heads/dev $DEV_SHA refs/heads/main $ZERO"
assert_push deny "pre-push: stray sha to master" "refs/heads/stray $STRAY_SHA refs/heads/master $MASTER_SHA"
assert_push allow "pre-push: dev sha to master" "refs/heads/dev $DEV_SHA refs/heads/master $MASTER_SHA"
assert_push deny "pre-push: delete dev" "(delete) $ZERO refs/heads/dev $DEV_SHA"
assert_push deny "pre-push: non-ff dev" "refs/heads/dev $MASTER_SHA refs/heads/dev $DEV_SHA"
# A remote tip the local clone does not know can only be reached by rewriting
# history (a fast-forward's old tip is always an ancestor, hence local), so
# the guard must fail closed instead of skipping the check (#48, finding 1195).
UNKNOWN_SHA="1234567890abcdef1234567890abcdef12345678"
assert_push deny "pre-push: dev remote tip unknown locally" "refs/heads/dev $DEV_SHA refs/heads/dev $UNKNOWN_SHA"
assert_push deny "pre-push: master remote tip unknown locally" "refs/heads/dev $DEV_SHA refs/heads/master $UNKNOWN_SHA"
assert_push allow "pre-push: work branch remote tip unknown locally" "refs/heads/feature/x $(git rev-parse feature/x) refs/heads/feature/x $UNKNOWN_SHA"
assert_push allow "pre-push: work branch" "refs/heads/feature/x $(git rev-parse feature/x) refs/heads/feature/x $ZERO"

# --- doctor ------------------------------------------------------------------
assert allow "doctor always exits 0" -- doctor

# The keepalive check (#298) reads the push URL only, so the fetch URL stays the
# local bare repo and `ls-remote` in doctor never opens a connection. The ssh
# shim stands in for `ssh -G` (the user's own ssh config must not decide).
SHIMS="$TMP/shims"
mkdir -p "$SHIMS"
printf '#!/bin/sh\necho "serveraliveinterval ${FAKE_SSH_INTERVAL:-0}"\n' >"$SHIMS/ssh"
chmod +x "$SHIMS/ssh"

# assert_keepalive_warning <present|absent> <description> <push url> [env assignments...]
assert_keepalive_warning() {
  local expected=$1 desc=$2 url=$3
  shift 3
  local out got="absent"
  git remote set-url --push origin "$url"
  out=$(env -u GIT_SSH_COMMAND PATH="$SHIMS:$PATH" "$@" "$GUARD" doctor 2>&1)
  git config --unset-all remote.origin.pushurl
  case "$out" in *"WARN no SSH keepalive"*) got="present" ;; esac
  if [ "$got" = "$expected" ]; then
    PASS=$((PASS + 1))
  else
    FAIL=$((FAIL + 1))
    echo "FAIL: $desc"
    echo "      expected warning $expected, got $got"
    echo "      doctor output: $out"
  fi
}

assert_keepalive_warning present "doctor: SSH push URL without keepalive" "git@example.invalid:o/r.git"
assert_keepalive_warning present "doctor: ssh:// push URL without keepalive" "ssh://git@example.invalid:22/o/r.git"
assert_keepalive_warning absent "doctor: keepalive in GIT_SSH_COMMAND" "git@example.invalid:o/r.git" \
  GIT_SSH_COMMAND="ssh -o ServerAliveInterval=30"
assert_keepalive_warning absent "doctor: keepalive in the ssh config" "git@example.invalid:o/r.git" \
  FAKE_SSH_INTERVAL=30
assert_keepalive_warning absent "doctor: HTTPS push URL needs no keepalive" "https://example.invalid/o/r.git"
git config core.sshCommand "ssh -o ServerAliveInterval=30 -o ServerAliveCountMax=10"
assert_keepalive_warning absent "doctor: keepalive in core.sshCommand" "git@example.invalid:o/r.git"
git config --unset core.sshCommand

echo
echo "git-guard tests: $PASS passed, $FAIL failed"
[ $FAIL -eq 0 ]
