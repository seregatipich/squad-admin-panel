#!/usr/bin/env bash
# test-repo-contracts.sh — run the shell suites of the repository harness in one
# go: the branch guard, the commit hygiene check, the issue-skill hook, the completion verifier, the
# pre-push checklist with real gitleaks, and the migration lint. Every other
# script contract is a TypeScript suite of `pnpm test:scripts`. The `checks`
# job in .github/workflows/ci.yml calls this; locally:
# `bash scripts/test-repo-contracts.sh`.
#
# Every suite runs even after another failed, so one run reports every broken
# contract; the failures are listed at the end and the exit status is 1 if there
# was any. The suites run in the order below. scripts/test-pre-push-checklist.sh
# needs `gitleaks` on PATH (the ci job installs it before calling this script).
#
# Exit 0 = every suite passed; 1 = at least one suite failed or is missing.
set -uo pipefail

scripts_dir=$(cd "$(dirname "$0")" && pwd)
cd "$scripts_dir/.."

SUITES=(
  test-git-guard
  test-commit-hygiene
  test-issue-skill-hook
  test-verify-done
  test-pre-push-checklist
  test-migration-lint
)

failed=()
for suite in "${SUITES[@]}"; do
  echo "=== $suite ==="
  started=$SECONDS
  if [ ! -f "$scripts_dir/$suite.sh" ]; then
    echo "test-repo-contracts: $scripts_dir/$suite.sh does not exist" >&2
    failed+=("$suite (missing)")
  elif bash "$scripts_dir/$suite.sh"; then
    echo "--- $suite passed in $((SECONDS - started))s"
  else
    echo "--- $suite FAILED after $((SECONDS - started))s" >&2
    failed+=("$suite")
  fi
done

if [ ${#failed[@]} -gt 0 ]; then
  echo "test-repo-contracts: ${#failed[@]} of ${#SUITES[@]} suite(s) failed:" >&2
  printf '  - %s\n' "${failed[@]}" >&2
  exit 1
fi
echo "test-repo-contracts: all ${#SUITES[@]} suites passed"
