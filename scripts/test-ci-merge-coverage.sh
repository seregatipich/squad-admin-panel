#!/usr/bin/env bash
# test-ci-merge-coverage.sh — contract test for scripts/ci-merge-coverage.sh with stubbed `gh` and
# `pnpm`: only the shard that finds every sibling blob merges (and downloads the missing ones), an
# earlier shard exits 0 without merging, a failed merge fails the script, and a bad call is a usage
# error. Run: bash scripts/test-ci-merge-coverage.sh
set -uo pipefail

repo_root=$(cd "$(dirname "$0")/.." && pwd)

fail() {
  echo "test-ci-merge-coverage: FAIL — $1" >&2
  exit 1
}

fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
mkdir -p "$fixture/bin" "$fixture/scripts" "$fixture/apps/web/.vitest-reports"
cp "$repo_root/scripts/ci-merge-coverage.sh" "$fixture/scripts/"

# gh: `api` lists the artifacts in $PUBLISHED; `run download --name N --dir D` drops a blob into D.
cat >"$fixture/bin/gh" <<'EOF'
#!/usr/bin/env bash
echo "$*" >>"$STUB_DIR/gh.log"
if [[ "$1" == api ]]; then
  printf '%s\n' $PUBLISHED
  exit 0
fi
name=$7
dir=$9
mkdir -p "$dir"
index=${name##*-}
echo '{}' >"$dir/blob-$index-$BLOB_COUNT.json"
EOF
# pnpm: records the call and where it ran; fails when MERGE_FAIL=1.
cat >"$fixture/bin/pnpm" <<'EOF'
#!/usr/bin/env bash
echo "$PWD: $*" >>"$STUB_DIR/pnpm.log"
[[ "${MERGE_FAIL:-0}" == 1 ]] && exit 1
exit 0
EOF
chmod +x "$fixture/bin/gh" "$fixture/bin/pnpm"

run_case() { # <own-index> <count> -> sets status; PUBLISHED and MERGE_FAIL come from the caller
  : >"$fixture/gh.log"
  : >"$fixture/pnpm.log"
  : >"$fixture/out"
  rm -f "$fixture"/apps/web/.vitest-reports/*
  echo '{}' >"$fixture/apps/web/.vitest-reports/blob-$1-$2.json"
  STUB_DIR="$fixture" BLOB_COUNT=$2 PATH="$fixture/bin:$PATH" GITHUB_RUN_ID=1 GITHUB_REPOSITORY=o/r \
    GITHUB_OUTPUT="$fixture/out" bash "$fixture/scripts/ci-merge-coverage.sh" web "$2" >"$fixture/stdout" 2>&1
  status=$?
}

# --- The last shard: its sibling's blob is published, so it downloads it and merges in apps/web. ---
PUBLISHED='vitest-blob-web-1 vitest-blob-web-2 vitest-api-other' run_case 2 2
[ "$status" -eq 0 ] || fail "last shard exited $status ($(cat "$fixture/stdout"))"
grep -Fq "run download 1 --repo o/r --name vitest-blob-web-1 --dir $fixture/apps/web/.vitest-reports" "$fixture/gh.log" ||
  fail "last shard did not download the sibling blob: $(cat "$fixture/gh.log")"
[ -f "$fixture/apps/web/.vitest-reports/blob-1-2.json" ] || fail 'the sibling blob is not next to the own one'
grep -Fxq "$fixture/apps/web: exec vitest run --merge-reports --coverage" "$fixture/pnpm.log" ||
  fail "last shard did not merge in apps/web: $(cat "$fixture/pnpm.log")"
grep -Fxq 'merged=true' "$fixture/out" || fail 'last shard did not report merged=true'

# --- An earlier shard: the sibling is not published yet, so nothing is merged or reported. ---
PUBLISHED='vitest-blob-web-1' run_case 1 2
[ "$status" -eq 0 ] || fail "earlier shard exited $status"
[ ! -s "$fixture/pnpm.log" ] || fail 'earlier shard merged although a sibling blob is missing'
[ ! -s "$fixture/out" ] || fail 'earlier shard reported merged=true'
grep -q 'not published yet' "$fixture/stdout" || fail 'earlier shard said nothing about deferring'

# --- A single missing sibling out of three still defers. ---
PUBLISHED='vitest-blob-web-1 vitest-blob-web-3' run_case 3 3
[ ! -s "$fixture/pnpm.log" ] || fail 'merged with shard 2 of 3 missing'

# --- A threshold miss in the merge fails the script and reports nothing. ---
PUBLISHED='vitest-blob-web-1 vitest-blob-web-2' MERGE_FAIL=1 run_case 2 2
[ "$status" -ne 0 ] || fail 'a failed merge did not fail the script'
[ ! -s "$fixture/out" ] || fail 'a failed merge reported merged=true'

# --- Usage errors. ---
for args in '' 'db 2' 'web 0' 'web x'; do
  # shellcheck disable=SC2086
  STUB_DIR="$fixture" PATH="$fixture/bin:$PATH" GITHUB_RUN_ID=1 GITHUB_REPOSITORY=o/r \
    bash "$fixture/scripts/ci-merge-coverage.sh" $args >/dev/null 2>&1
  [ "$?" -eq 2 ] || fail "'ci-merge-coverage.sh $args' did not exit 2"
done

echo "test-ci-merge-coverage: OK — only the last shard merges, a failed merge fails, usage is checked"
