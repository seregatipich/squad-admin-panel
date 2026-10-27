#!/usr/bin/env bash
# Pre-commit hook body for lefthook's `biome-check` command (see #151).
# Run from the repository root.
#
# Biome 2.2's `--staged` does not honour the `!**/drizzle` exclusion in
# biome.json, and drizzle-kit writes its snapshots in its own JSON layout, so
# the staged paths are listed here with that directory excluded. They reach
# Biome through xargs, which splits the list below the platform's
# command-line limit instead of expanding it into one `sh -c` string.
git diff --cached --name-only --diff-filter=ACMR -z -- . ':(exclude)packages/db/drizzle' |
  xargs -0 -r pnpm exec biome check --error-on-warnings --no-errors-on-unmatched --files-ignore-unknown=true
