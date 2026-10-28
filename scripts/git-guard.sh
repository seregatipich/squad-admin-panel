#!/usr/bin/env bash
# git-guard.sh — mechanical enforcement of the CLAUDE.md branch model.
#
# Single source of truth for the agent enforcement harness. Every layer is a
# thin adapter around this script:
#   - Claude Code PreToolUse hook  -> check-command  (scripts/git-guard-hook.sh)
#   - lefthook pre-commit          -> check-commit
#   - lefthook pre-push            -> check-push
#
# Rules enforced (see CLAUDE.md "Branch model"):
#   - a branch named `main` must never be created, checked out, or pushed
#   - no direct commits on `master` or `dev` (`dev` allows commits only while
#     resolving a merge, i.e. MERGE_HEAD exists)
#   - `master` only receives SHAs that are already reachable from `dev`
#   - work branches are created from `dev`, never from `master`
#   - no force-pushes or deletions of `master`/`dev`, no `push --all/--mirror`
#
# Exit codes: 0 = allow, 2 = deny (reason on stderr). Compatible with
# Claude Code hooks and native git hooks.
#
# Command-string analysis is heuristic (whitespace tokenization, split on
# `&&`/`||`/`;`/`|`); exotic quoting can slip past it. The GitHub rulesets
# layer (.github/rulesets/) is the authoritative backstop.
#
# Compatible with bash 3.2 (macOS system bash).

set -u
set -f # no globbing — command strings are tokenized with plain word splitting

WORKFLOW_HINT="See CLAUDE.md: branch off dev (git switch -c feature/<slug> origin/dev), merge --no-ff into dev, promote with git push origin origin/dev:master."

deny() {
  echo "git-guard: BLOCKED — $1" >&2
  echo "git-guard: $WORKFLOW_HINT" >&2
  exit 2
}

# Directory the guarded git command operates in (set from `git -C <dir>`).
GIT_DIR_ARG=""

g() {
  if [ -n "$GIT_DIR_ARG" ]; then
    git -C "$GIT_DIR_ARG" "$@"
  else
    git "$@"
  fi
}

current_branch() {
  g rev-parse --abbrev-ref HEAD 2>/dev/null || true
}

in_merge() {
  local gitdir
  gitdir=$(g rev-parse --git-dir 2>/dev/null) || return 1
  [ -n "$GIT_DIR_ARG" ] && case "$gitdir" in /*) ;; *) gitdir="$GIT_DIR_ARG/$gitdir" ;; esac
  [ -f "$gitdir/MERGE_HEAD" ]
}

# True when $1 resolves to a commit reachable from dev (or origin/dev) —
# the definition of "went through the integration branch".
sha_reaches_dev() {
  local sha ref
  sha=$(g rev-parse -q --verify "$1^{commit}" 2>/dev/null) || return 1
  for ref in origin/dev dev; do
    if g rev-parse -q --verify "$ref" >/dev/null 2>&1 &&
      g merge-base --is-ancestor "$sha" "$ref" 2>/dev/null; then
      return 0
    fi
  done
  return 1
}

strip_ref_prefix() {
  echo "$1" | sed -e 's|^refs/heads/||' -e 's|^heads/||'
}

is_main_ref() {
  [ "$(strip_ref_prefix "$1")" = "main" ]
}

# ---------------------------------------------------------------------------
# check-commit: native pre-commit form of the branch rules.
# ---------------------------------------------------------------------------
check_commit() {
  local branch
  branch=$(current_branch)
  case "$branch" in
  main)
    deny "committing on 'main' — this branch must not exist; delete it and work off dev"
    ;;
  master)
    deny "direct commit on master — master only receives promotions from dev"
    ;;
  dev)
    in_merge || deny "direct commit on dev — dev only receives merges from work branches (commits are allowed mid-merge to resolve conflicts)"
    ;;
  esac
  exit 0
}

# ---------------------------------------------------------------------------
# check-push <remote> <url>: native pre-push hook. Reads refspec lines
# "<local-ref> <local-sha> <remote-ref> <remote-sha>" from stdin.
# ---------------------------------------------------------------------------
check_push() {
  local zero="0000000000000000000000000000000000000000"
  local local_ref local_sha remote_ref remote_sha branch
  while read -r local_ref local_sha remote_ref remote_sha; do
    [ -z "$remote_ref" ] && continue
    branch=$(strip_ref_prefix "$remote_ref")
    if [ "$branch" = "main" ]; then
      deny "pushing ref '$remote_ref' — a 'main' branch must never exist"
    fi
    if [ "$local_sha" = "$zero" ]; then
      case "$branch" in
      master | dev) deny "deleting remote branch '$branch'" ;;
      esac
      continue
    fi
    case "$branch" in
    master)
      sha_reaches_dev "$local_sha" ||
        deny "pushing $local_sha to master — the commit is not reachable from dev; master only receives promotions from dev"
      ;;
    esac
    # Reject non-fast-forward updates of the protected branches. A fast-forward
    # always builds on the old remote tip, so a tip missing from the local
    # clone can only be replaced by rewriting history: fail closed.
    case "$branch" in
    master | dev)
      [ "$remote_sha" = "$zero" ] && continue
      git rev-parse -q --verify "$remote_sha^{commit}" >/dev/null 2>&1 ||
        deny "pushing to '$branch' whose remote tip $remote_sha is unknown locally — git fetch first; history of protected branches must never be rewritten"
      git merge-base --is-ancestor "$remote_sha" "$local_sha" 2>/dev/null ||
        deny "non-fast-forward push to '$branch' — history of protected branches must never be rewritten"
      ;;
    esac
  done
  exit 0
}

# ---------------------------------------------------------------------------
# check-command "<shell string>": static + repo-state analysis of a proposed
# command, for agent-layer PreToolUse hooks.
# ---------------------------------------------------------------------------

# Analyze one tokenized git invocation ($@ = argv after `git` + global flags).
analyze_git() {
  local sub=$1
  shift
  case "$sub" in
  checkout | switch) analyze_checkout_switch "$@" ;;
  branch) analyze_branch "$@" ;;
  commit) analyze_commit_cmd ;;
  merge) analyze_merge "$@" ;;
  push) analyze_push "$@" ;;
  esac
}

analyze_checkout_switch() {
  local new_branch="" start_point="" arg positional=""
  while [ $# -gt 0 ]; do
    arg=$1
    case "$arg" in
    -b | -B | -c | -C | --orphan)
      shift
      [ $# -gt 0 ] && new_branch=$1
      ;;
    -t | --track)
      shift
      [ $# -gt 0 ] && is_main_ref "${1#*/}" &&
        deny "tracking a remote 'main' branch — a 'main' branch must never exist"
      ;;
    --) ;;
    -*) ;;
    *)
      if [ -n "$new_branch" ]; then
        start_point=$arg
      else
        positional=$arg
      fi
      ;;
    esac
    shift
  done

  if [ -n "$new_branch" ]; then
    is_main_ref "$new_branch" && deny "creating a branch named 'main' — it must never exist; master is the default branch"
    case "$start_point" in
    master | origin/master | refs/heads/master)
      deny "creating '$new_branch' from master — work branches are created from dev"
      ;;
    "")
      case "$(current_branch)" in
      master) deny "creating '$new_branch' while on master — work branches are created from dev (git switch -c $new_branch origin/dev)" ;;
      esac
      ;;
    esac
  elif [ -n "$positional" ] && is_main_ref "$positional"; then
    deny "checking out 'main' — this branch must never exist"
  fi
  return 0
}

analyze_branch() {
  local args="" arg deleting="" moving="" listing=""
  while [ $# -gt 0 ]; do
    arg=$1
    case "$arg" in
    -d | -D | --delete) deleting=1 ;;
    # rename/copy: the destination positional is a NEW branch name — enforce it.
    -m | -M | --move | -c | -C | --copy) moving=1 ;;
    # read-only query/list flags: `git branch` names a branch as a pattern or
    # filter argument, not as a branch to create (e.g. `git branch --list main`).
    -l | --list | -a | --all | -r | --remotes | --contains | --no-contains | \
      --merged | --no-merged | --points-at | --show-current | -v | -vv | \
      --verbose | --column | --no-column | --format | --format=* | --sort=* | \
      --edit-description)
      listing=1
      ;;
    --) ;;
    -*) ;;
    *) args="$args $arg" ;;
    esac
    shift
  done
  # Deletion and read-only list/query forms never create or rename a branch.
  [ -n "$deleting" ] && return 0
  { [ -n "$listing" ] && [ -z "$moving" ]; } && return 0
  local a
  for a in $args; do
    is_main_ref "$a" && deny "creating or renaming to a branch named 'main' — it must never exist"
  done
  # `git branch <new> master` — creating a branch off master.
  set -- $args
  if [ -z "$moving" ] && [ $# -ge 2 ]; then
    case "$2" in
    master | origin/master) deny "creating '$1' from master — work branches are created from dev" ;;
    esac
  fi
  return 0
}

analyze_commit_cmd() {
  local branch
  branch=$(current_branch)
  case "$branch" in
  main)
    deny "committing on 'main' — this branch must not exist; delete it and work off dev"
    ;;
  master)
    deny "direct commit on master — master only receives promotions from dev"
    ;;
  dev)
    in_merge || deny "direct commit on dev — dev only receives merges from work branches (commits are allowed mid-merge to resolve conflicts)"
    ;;
  esac
  return 0
}

analyze_merge() {
  local branch target="" arg
  branch=$(current_branch)
  for arg in "$@"; do
    case "$arg" in
    --) ;;
    -m | -F | -S | --gpg-sign=* | -X | --strategy=* | --strategy-option=*) ;;
    -*) ;;
    *) target=$arg ;;
    esac
  done
  case "$branch" in
  main)
    deny "merging while on 'main' — this branch must not exist"
    ;;
  master)
    case "$target" in
    dev | origin/dev | refs/heads/dev | "") ;;
    *) deny "merging '$target' into master — master only receives merges from dev" ;;
    esac
    ;;
  esac
  [ -n "$target" ] && is_main_ref "$target" &&
    deny "merging 'main' — this branch must not exist"
  return 0
}

analyze_push() {
  local remote="" refspecs="" force="" no_verify="" arg
  while [ $# -gt 0 ]; do
    arg=$1
    case "$arg" in
    --all | --branches) deny "git push --all — push branches explicitly so the branch model can be enforced" ;;
    --mirror) deny "git push --mirror — mirrors rewrite protected branches" ;;
    --no-verify) no_verify=1 ;;
    -f | --force | --force-with-lease | --force-with-lease=* | --force-if-includes) force=1 ;;
    -d | --delete)
      shift
      continue_with_delete "$remote" "$@"
      return 0
      ;;
    -o | --push-option | --repo | --receive-pack | --exec)
      shift
      ;;
    --) ;;
    -*) ;;
    *)
      if [ -z "$remote" ]; then
        remote=$arg
      else
        refspecs="$refspecs $arg"
      fi
      ;;
    esac
    shift
  done

  if [ -z "$refspecs" ]; then
    # `git push` / `git push origin`: destination is the current branch.
    local branch
    branch=$(current_branch)
    case "$branch" in
    main) deny "pushing 'main' — this branch must never exist" ;;
    master)
      [ -n "$force" ] && deny "force-pushing master"
      [ -n "$no_verify" ] && deny "pushing master with --no-verify — the branch-guard hook is the only local check on this branch"
      sha_reaches_dev "HEAD" ||
        deny "pushing master at a commit not reachable from dev — promote with: git push origin origin/dev:master"
      ;;
    dev)
      [ -n "$force" ] && deny "force-pushing dev"
      [ -n "$no_verify" ] && deny "pushing dev with --no-verify — the branch-guard hook is the only local check on this branch"
      ;;
    esac
    return 0
  fi

  local spec src dst spec_force
  for spec in $refspecs; do
    spec_force=$force
    case "$spec" in +*)
      spec_force=1
      spec=${spec#+}
      ;;
    esac
    case "$spec" in
    *:*)
      src=${spec%%:*}
      dst=${spec#*:}
      ;;
    *)
      src=$spec
      dst=$spec
      ;;
    esac
    # `HEAD` and `@` push to the branch currently checked out, so resolve
    # them before matching the protected names.
    case "$dst" in
    HEAD | @) dst=$(current_branch) ;;
    esac
    dst=$(strip_ref_prefix "$dst")
    case "$dst" in
    main)
      deny "pushing to 'main' — this branch must never exist"
      ;;
    master)
      [ -z "$src" ] && deny "deleting remote master"
      [ -n "$spec_force" ] && deny "force-pushing master"
      [ -n "$no_verify" ] && deny "pushing master with --no-verify — the branch-guard hook is the only local check on this branch"
      sha_reaches_dev "$src" ||
        deny "pushing '$src' to master — the commit is not reachable from dev; master only receives promotions from dev"
      ;;
    dev)
      [ -z "$src" ] && deny "deleting remote dev"
      [ -n "$spec_force" ] && deny "force-pushing dev"
      [ -n "$no_verify" ] && deny "pushing dev with --no-verify — the branch-guard hook is the only local check on this branch"
      ;;
    esac
  done
  return 0
}

continue_with_delete() {
  # `git push --delete <remote> <branch>...` (remote may already be parsed).
  local remote=$1
  shift
  local arg
  for arg in "$@"; do
    case "$arg" in
    -*) ;;
    *)
      if [ -z "$remote" ]; then
        remote=$arg
        continue
      fi
      case "$(strip_ref_prefix "$arg")" in
      master) deny "deleting remote master" ;;
      dev) deny "deleting remote dev" ;;
      esac
      ;;
    esac
  done
}

# Strip one layer of matching leading/trailing quotes from a token (heuristic
# best-effort — the tokenizer above does plain word-splitting, not real shell
# parsing, so a quoted value still carries its quote characters until this
# runs).
strip_quotes() {
  local s=$1
  case "$s" in
  \"*\") s=${s#\"} ;;
  esac
  case "$s" in
  *\") s=${s%\"} ;;
  esac
  case "$s" in
  \'*\') s=${s#\'} ;;
  esac
  case "$s" in
  *\') s=${s%\'} ;;
  esac
  printf '%s' "$s"
}

# Directory the guarded command last `cd`/`pushd`-ed into (mutated across
# process_segment calls within one check_command run).
CD_DIR=""
PROJECT_COMMON=""

# Analyze one shell segment (already split on &&/||/;/|). Recurses for
# `bash -c '...'` / `sh -c '...'` wrappers so a nested command string is
# still policed. Calls deny()/exit 2 directly — never inside a subshell, so
# the exit always propagates out of check_command.
process_segment() {
  local segment=$1
  set -- $segment

  # Strip wrapper prefixes that would otherwise let a git invocation hide
  # from the tokenizer: VAR=val assignments, `command`/`exec`, `time`,
  # `nohup`, `env [-i] [VAR=val...] <cmd>`, `sudo [flags] <cmd>`.
  while [ $# -gt 0 ]; do
    case "$1" in
    *=*) shift ;;
    command | exec | time | nohup) shift ;;
    env)
      shift
      while [ $# -gt 0 ]; do
        case "$1" in
        -*) shift ;;
        *=*) shift ;;
        *) break ;;
        esac
      done
      ;;
    sudo)
      shift
      while [ $# -gt 0 ]; do
        case "$1" in
        -*) shift ;;
        *) break ;;
        esac
      done
      ;;
    *) break ;;
    esac
  done
  [ $# -eq 0 ] && return 0

  # `bash -c '<cmd>'` / `sh -c '<cmd>'`: unwrap and recursively analyze the
  # inner command string as its own set of segments.
  case "$1" in
  bash | sh | /bin/bash | /bin/sh | /usr/bin/bash | /usr/bin/sh)
    if [ "${2:-}" = "-c" ] && [ $# -ge 3 ]; then
      # $3 alone only carries the first whitespace-delimited word of the
      # quoted script (this tokenizer never re-parses quoting) — recover the
      # whole inner command from the original segment text instead.
      local inner sub rest
      rest=${segment#*-c }
      inner=$(strip_quotes "$rest")
      while IFS= read -r sub; do
        [ -n "$sub" ] && process_segment "$sub"
      done < <(printf '%s\n' "$inner" | sed -E $'s/\\|\\||&&|;|\\|/\\\n/g')
    fi
    return 0
    ;;
  esac

  # Track directory changes so later segments are checked against the repo
  # they actually target. A dynamic target ($(...), $VAR) can't be resolved
  # statically — treated as "not this repo". Quotes around a literal path
  # are stripped so `cd "/path/to/repo"` still matches.
  if [ "$1" = "cd" ] || [ "$1" = "pushd" ]; then
    if [ $# -ge 2 ]; then
      case "$2" in
      *'$'* | *'`'*) CD_DIR="__unknown__" ;;
      *) CD_DIR=$(strip_quotes "$2") ;;
      esac
    fi
    return 0
  fi

  # Recognize `git` invoked by an absolute/relative path (e.g. /usr/bin/git),
  # not just the bare command name.
  case "$1" in
  git | */git) ;;
  *) return 0 ;;
  esac
  shift

  # Consume git global flags; remember -C <dir> for repo-state checks.
  GIT_DIR_ARG=""
  while [ $# -gt 0 ]; do
    case "$1" in
    -C)
      shift
      [ $# -gt 0 ] && GIT_DIR_ARG=$(strip_quotes "$1")
      shift
      ;;
    -c | --git-dir | --work-tree | --namespace)
      shift
      shift
      ;;
    --git-dir=* | --work-tree=* | -c*) shift ;;
    -*) shift ;;
    *) break ;;
    esac
  done
  [ $# -eq 0 ] && return 0

  [ -z "$GIT_DIR_ARG" ] && [ -n "$CD_DIR" ] && GIT_DIR_ARG=$CD_DIR
  [ "$GIT_DIR_ARG" = "__unknown__" ] && return 0
  if [ -n "$PROJECT_COMMON" ]; then
    local target_common
    target_common=$(g rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)
    [ "$target_common" = "$PROJECT_COMMON" ] || return 0
  fi

  analyze_git "$@"
}

check_command() {
  local cmd=$1
  # Fast path: nothing git-related in the command.
  case "$cmd" in
  *git*) ;;
  *) exit 0 ;;
  esac

  # The guard only polices THIS repository (worktrees included). Commands
  # targeting other repos — scratch fixtures, clones under /tmp — are allowed.
  PROJECT_COMMON=$(git -C "$(cd "$(dirname "$0")/.." && pwd)" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)
  CD_DIR=""

  # Split compound commands into segments; analyze each git invocation. The
  # while loop runs in the current shell (process substitution, not a pipe),
  # so a deny()/exit 2 inside process_segment terminates the whole script.
  local segment
  while IFS= read -r segment; do
    process_segment "$segment"
  done < <(echo "$cmd" | sed -E $'s/\\|\\||&&|;|\\|/\\\n/g')
  exit 0
}

# ---------------------------------------------------------------------------
# doctor: environment sanity report (never blocks).
# ---------------------------------------------------------------------------
doctor() {
  local ok=1
  echo "git-guard doctor"
  local hooks_path
  hooks_path=$(git config core.hooksPath 2>/dev/null || true)
  if [ -n "$hooks_path" ] && [ "$hooks_path" != ".git/hooks" ] &&
    ! grep -qs lefthook "$hooks_path/pre-commit" 2>/dev/null; then
    echo "  WARN core.hooksPath=$hooks_path shadows .git/hooks and does not delegate to lefthook — the pre-commit/pre-push guard will NOT run in this clone"
    ok=0
  fi
  if git rev-parse -q --verify main >/dev/null 2>&1; then
    echo "  WARN local branch 'main' exists — delete it (git branch -D main); the branch model forbids it"
    ok=0
  fi
  if git ls-remote --exit-code --heads origin main >/dev/null 2>&1; then
    echo "  WARN origin has a 'main' branch — it must be deleted"
    ok=0
  fi
  if git rev-parse -q --verify origin/master >/dev/null 2>&1 &&
    git rev-parse -q --verify origin/dev >/dev/null 2>&1; then
    if ! git merge-base --is-ancestor origin/master origin/dev 2>/dev/null; then
      echo "  WARN origin/master is not an ancestor of origin/dev — a commit reached master without going through dev; back-merge to reconcile"
      ok=0
    fi
  fi
  if ! command -v jq >/dev/null 2>&1; then
    echo "  WARN jq not installed — the Claude Code hook adapter falls back to python3 for JSON parsing"
  fi
  # git opens the push connection before the pre-push hook runs, and GitHub
  # closes an idle SSH session after about 6 minutes, so a push whose checklist
  # runs longer dies with exit 141 unless ssh sends keepalives (#298). HTTPS is
  # stateless per request and local paths open no session: only SSH counts.
  local push_url ssh_host ssh_command keepalive
  push_url=$(git remote get-url --push origin 2>/dev/null || true)
  ssh_host=""
  case "$push_url" in
    ssh://*)
      ssh_host=${push_url#ssh://}
      ssh_host=${ssh_host%%/*}
      ssh_host=${ssh_host#*@}
      ssh_host=${ssh_host%%:*}
      ;;
    *://* | /* | ./* | ../*) ;;
    *@*:*)
      ssh_host=${push_url#*@}
      ssh_host=${ssh_host%%:*}
      ;;
  esac
  if [ -n "$ssh_host" ]; then
    ssh_command=${GIT_SSH_COMMAND:-$(git config core.sshCommand 2>/dev/null || true)}
    keepalive=$(printf '%s\n' "$ssh_command" | tr '[:upper:]' '[:lower:]' |
      sed -n 's/.*serveraliveinterval[= ]*\([0-9][0-9]*\).*/\1/p')
    if [ -z "$keepalive" ]; then
      keepalive=$(ssh -G "$ssh_host" 2>/dev/null | awk '$1 == "serveraliveinterval" { print $2; exit }')
    fi
    if [ "${keepalive:-0}" = 0 ]; then
      echo "  WARN no SSH keepalive for $ssh_host: GitHub closes the push connection after about 6 idle minutes while the pre-push checklist runs (push exits 141); run: git config core.sshCommand \"ssh -o ServerAliveInterval=30 -o ServerAliveCountMax=10\""
      ok=0
    fi
  fi
  [ $ok -eq 1 ] && echo "  OK no branch-model problems detected"
  exit 0
}

case "${1:-}" in
check-command)
  shift
  check_command "${1:-}"
  ;;
check-commit) check_commit ;;
check-push)
  shift
  check_push "$@"
  ;;
doctor) doctor ;;
*)
  echo "usage: git-guard.sh check-command \"<shell string>\" | check-commit | check-push <remote> <url> | doctor" >&2
  exit 64
  ;;
esac
