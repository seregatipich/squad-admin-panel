#!/usr/bin/env bash
# commit-hygiene.sh — keeps the history of `dev` free of commits that carry no change of their own.
# Runs from lefthook `pre-push` (it reads the native refspec lines on stdin) and by hand
# (`bash scripts/commit-hygiene.sh` checks origin/dev..HEAD). Only a push that updates
# `refs/heads/dev` is checked; work branches and the master promotion pass.
#
# Every push to `dev` deploys the stand, so a commit that exists only to record progress costs a
# merge commit and a deploy as well. Measured on 2026-10-07..29: 131 of 1,719 commits on `dev`
# touched nothing but docs/development/remediation/ (tasks.json, progress.md, metrics.csv, briefs).
#
# Refused, each with the commits listed:
#   1. A `fixup!`, `squash!`, `amend!` or `wip` commit: fold it into the commit it belongs to
#      (`git commit --amend`, or `git reset --soft <base> && git commit`) before pushing.
#   2. More than one commit that touches only docs/development/remediation/: record the state once.
#   3. A push whose only changes are such state commits: let the state ride with the next code merge.
#      `COMMIT_HYGIENE_ALLOW_STATE_ONLY=1` allows it for a final handoff that must not wait.
#
# Exit 0 = clean (or not a dev push), 1 = refused. Tests: scripts/test-commit-hygiene.sh.
set -uo pipefail
cd "$(git rev-parse --show-toplevel)" || exit 1

readonly ZERO_SHA=0000000000000000000000000000000000000000
readonly STATE_PREFIX='docs/development/remediation/'
readonly UNFINISHED_SUBJECT='^(fixup!|squash!|amend!|wip([^a-z]|$))'

declare -a ranges=()
if [ -t 0 ]; then
  ranges+=("origin/dev..HEAD")
else
  while read -r -t 1 _ local_sha remote_ref remote_sha; do
    [ "$remote_ref" = refs/heads/dev ] && [ "$local_sha" != "$ZERO_SHA" ] || continue
    if [ "$remote_sha" = "$ZERO_SHA" ]; then ranges+=("origin/dev..$local_sha"); else ranges+=("$remote_sha..$local_sha"); fi
  done
fi
[ ${#ranges[@]} -gt 0 ] || exit 0

declare -a unfinished=() state_only=()
other_commits=0
for range in "${ranges[@]}"; do
  while IFS=$'\t' read -r sha subject; do
    [ -n "$sha" ] || continue
    if grep -qiE "$UNFINISHED_SUBJECT" <<<"$subject"; then
      unfinished+=("${sha:0:9} $subject")
    fi
    files="$(git diff-tree --no-commit-id --name-only -r "$sha")"
    if [ -n "$files" ] && ! grep -qv "^$STATE_PREFIX" <<<"$files"; then
      state_only+=("${sha:0:9} $subject")
    else
      other_commits=$((other_commits + 1))
    fi
  done < <(git log --no-merges --format='%H%x09%s' "$range")
done

fail=0
if [ ${#unfinished[@]} -gt 0 ]; then
  fail=1
  printf '\033[31m✗ [commit-hygiene] unfinished commits (fold each into the commit it belongs to):\033[0m\n'
  printf '    %s\n' "${unfinished[@]}"
fi
if [ ${#state_only[@]} -gt 1 ]; then
  fail=1
  printf '\033[31m✗ [commit-hygiene] %d commits touch only %s — record the state in one commit:\033[0m\n' "${#state_only[@]}" "$STATE_PREFIX"
  printf '    %s\n' "${state_only[@]}"
fi
if [ ${#state_only[@]} -ge 1 ] && [ "$other_commits" -eq 0 ] && [ "${COMMIT_HYGIENE_ALLOW_STATE_ONLY:-0}" != 1 ]; then
  fail=1
  printf '\033[31m✗ [commit-hygiene] this push changes only %s — keep it local until the next code merge, or set COMMIT_HYGIENE_ALLOW_STATE_ONLY=1 for a final handoff\033[0m\n' "$STATE_PREFIX"
fi
exit "$fail"
