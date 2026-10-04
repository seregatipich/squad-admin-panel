#!/usr/bin/env bash
# ci-merge-coverage.sh — enforce the merged coverage thresholds of a sharded suite from inside the
# shard job that finishes last, so no separate job (checkout, install, download) sits at the tail of ci.
#
# Usage: bash scripts/ci-merge-coverage.sh <api|web> <shard-count>
#
# Every shard of a package uploads its blob report as the artifact `vitest-blob-<package>-<index>`
# (see scripts/ci-test-shard.sh) and then runs this script. The script lists the run's artifacts:
#   - if a sibling shard's blob is not there yet, that shard will finish later and runs the merge
#     itself, so this one exits 0 without doing anything;
#   - if every sibling's blob is there, this is the last shard: it downloads the sibling blobs next to
#     its own and runs `vitest run --merge-reports --coverage` in apps/<package>, which applies the
#     thresholds from that package's vitest.config.ts to the merged coverage, exactly as the former
#     `coverage` job did. A threshold miss fails this shard's job and so the `gate`.
# When the merge ran and passed, `merged=true` is written to $GITHUB_OUTPUT; the workflow then uploads a
# `coverage-enforced-<package>` marker artifact. The `gate` job fails unless both markers exist, so a
# run where every shard believed a sibling was still pending (artifact listing lag) is red, never
# silently unchecked.
#
# Environment (set by GitHub Actions; the job needs `actions: read`):
#   GITHUB_RUN_ID, GITHUB_REPOSITORY, GH_TOKEN  to list and download the run's artifacts
#   GITHUB_OUTPUT                               where merged=true is written (default: stdout)
#
# Exit 0 = not the last shard, or the merge passed; 2 = usage error; otherwise the merge or a
# download failed.
set -euo pipefail

package=${1:-}
count=${2:-}
[[ "$package" =~ ^(api|web)$ && "$count" =~ ^[1-9][0-9]*$ ]] || {
  echo "usage: ci-merge-coverage.sh <api|web> <shard-count>" >&2
  exit 2
}
: "${GITHUB_RUN_ID:?GITHUB_RUN_ID is not set}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is not set}"

repo_root=$(cd "$(dirname "$0")/.." && pwd)
package_dir="$repo_root/apps/$package"
reports="$package_dir/.vitest-reports"
output=${GITHUB_OUTPUT:-/dev/stdout}

published=$(gh api --paginate "repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}/artifacts" \
  --jq '.artifacts[].name')

missing=0
for ((index = 1; index <= count; index++)); do
  [[ -f "$reports/blob-$index-$count.json" ]] && continue
  if grep -Fxq "vitest-blob-$package-$index" <<<"$published"; then
    gh run download "$GITHUB_RUN_ID" --repo "$GITHUB_REPOSITORY" \
      --name "vitest-blob-$package-$index" --dir "$reports"
  else
    missing=$((missing + 1))
  fi
done

if [[ "$missing" -gt 0 ]]; then
  echo "ci-merge-coverage: $missing of $count $package shard blobs not published yet; the last shard merges"
  exit 0
fi

echo "ci-merge-coverage: all $count $package blobs present; merging and enforcing the thresholds"
rm -rf "$package_dir/coverage"
cd "$package_dir"
pnpm exec vitest run --merge-reports --coverage
echo "merged=true" >>"$output"
