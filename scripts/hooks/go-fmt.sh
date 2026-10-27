#!/usr/bin/env bash
# Pre-commit hook body for lefthook's `go-fmt` command (see #151 for why it is
# a script, not a multi-line `run:`). Run from the repository root.
#
# `gofmt -l` lists unformatted files but exits 0 either way, so the list itself
# must fail the hook. The bridge only builds for Linux, so vet targets
# linux/amd64 like its build script; a plain `go vet` fails on macOS for the
# Linux-only syscalls.
if ! command -v go >/dev/null 2>&1; then
  echo "[go-fmt] skipping gofmt and go vet: go is not on PATH (the ci go job still runs them)"
  exit 0
fi
cd apps/bridge || exit 1
unformatted="$(gofmt -l -s .)"
if [ -n "$unformatted" ]; then
  echo "[go-fmt] not gofmt -s formatted (fix with: gofmt -w -s apps/bridge):"
  echo "$unformatted"
  exit 1
fi
GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go vet ./...
