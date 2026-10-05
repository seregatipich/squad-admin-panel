#!/usr/bin/env bash
# gitleaks-staged.sh — lefthook pre-commit adapter.
#
# Extracted from lefthook.yml's multi-line `run` block: on Windows lefthook
# hands `run: |` text to `sh -c` and CRLF/truncation breaks the parse
# ("-c: line N: syntax error: unexpected end of file"), so the hook failed
# even when gitleaks was absent and the scan was meant to be skipped.
set -euo pipefail

if ! command -v gitleaks >/dev/null 2>&1; then
  echo "[gitleaks] skipping the staged secret scan: gitleaks is not installed"
  exit 0
fi
gitleaks protect --staged --config .github/gitleaks.toml --no-banner --redact
