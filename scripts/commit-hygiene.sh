#!/usr/bin/env bash
# commit-hygiene.sh — keeps the history of `dev` free of commits that carry no change of their own.
# Runs from lefthook `pre-push` (it reads the native refspec lines on stdin) and by hand
# (`bash scripts/commit-hygiene.sh` checks origin/dev..HEAD). Only a push that updates
# `refs/heads/dev` is checked; work branches and the master promotion pass.
#
# Every push to `dev` deploys the stand, so a commit that only exists to be corrected later costs a
# merge commit and a deploy as well.
#
# Refused, with the commits listed: a `fixup!`, `squash!`, `amend!` or `wip` commit. Fold it into the
# commit it belongs to (`git commit --amend`, or `git reset --soft <base> && git commit`) before pushing.
#
# Exit 0 = clean (or not a dev push), 1 = refused. Tests: scripts/test-commit-hygiene.sh.
set -uo pipefail
cd "$(git rev-parse --show-toplevel)" || exit 1

readonly ZERO_SHA=0000000000000000000000000000000000000000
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

declare -a unfinished=()
for range in "${ranges[@]}"; do
  while IFS=$'\t' read -r sha subject; do
    [ -n "$sha" ] || continue
    if grep -qiE "$UNFINISHED_SUBJECT" <<<"$subject"; then
      unfinished+=("${sha:0:9} $subject")
    fi
  done < <(git log --no-merges --format='%H%x09%s' "$range")
done

fail=0
if [ ${#unfinished[@]} -gt 0 ]; then
  fail=1
  printf '\033[31m✗ [commit-hygiene] unfinished commits (fold each into the commit it belongs to):\033[0m\n'
  printf '    %s\n' "${unfinished[@]}"
fi
exit "$fail"
