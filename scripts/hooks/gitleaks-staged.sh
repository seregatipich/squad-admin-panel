#!/usr/bin/env bash
# Pre-commit hook body for lefthook's `gitleaks` command: scans the staged
# changes for secrets. Lives in a script because lefthook 2.x hands a
# multi-line `run:` to `sh -c` as one argument, which Git for Windows mangles
# (see #151). Run from the repository root.
if ! command -v gitleaks >/dev/null 2>&1; then
  echo "[gitleaks] skipping the staged secret scan: gitleaks is not installed"
  exit 0
fi
gitleaks protect --staged --config .github/gitleaks.toml --no-banner --redact
