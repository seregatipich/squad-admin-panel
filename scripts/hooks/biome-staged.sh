#!/usr/bin/env bash
# Pre-commit hook body for lefthook's `biome-check` command (see #151).
# Run from the repository root.
#
# The staged paths reach Biome through xargs, which splits the list below the
# platform's command-line limit instead of expanding it into one `sh -c` string.
git diff --cached --name-only --diff-filter=ACMR -z |
  xargs -0 -r pnpm exec biome check --error-on-warnings --no-errors-on-unmatched --files-ignore-unknown=true
