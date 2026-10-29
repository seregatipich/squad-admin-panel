#!/usr/bin/env bash
# sync-bridge-inputs.sh <checkout-dir> — copies what the host bridge runs as root for its
# backup RPCs (the compose file, every compose file it extends or includes, the env files
# and restore.sh) to BRIDGE_INPUTS_DIR (default /usr/local/lib/panel-host-bridge/deploy,
# the bridge's PANEL_COMPOSE_DIR) at the same relative paths, root-owned. Only root
# refreshes it, at install and deploy time, so an edit the deploy user makes to the
# checkout between two syncs does not reach the bridge, and the bridge refuses a compose
# dir that is not root-owned throughout (fsx.RequireRootOwnedTree). PANEL_COMPOSE_FILE and PANEL_COMPOSE_ENV_FILES default as in
# install-host-bridge.sh. Every input is checked before anything is written; each file is
# renamed into place, and files that are no longer inputs are removed afterwards, so a
# failed run leaves the previous mirror. Run by install-host-bridge.sh, bootstrap.sh and
# deploy-stand.sh.
set -euo pipefail
# The staged copies of the env files hold secrets: nobody else may read them before chmod.
umask 077

die() { printf 'sync-bridge-inputs: %s\n' "$*" >&2; exit 1; }

[[ "$(id -u)" -eq 0 ]] || die "must run as root (the mirror is root-owned)"
[[ $# -eq 1 && -d "$1" ]] || die "usage: sync-bridge-inputs.sh <checkout-dir>"
checkout="$(cd "$1" && pwd -P)"
target="${BRIDGE_INPUTS_DIR:-/usr/local/lib/panel-host-bridge/deploy}"
# Stale files are pruned below, so a mistyped target must never be some other directory.
[[ "$target" == /*/panel-host-bridge/deploy ]] || die "BRIDGE_INPUTS_DIR must be an absolute path ending in /panel-host-bridge/deploy (got '${target}')"
if [[ ! -f "$checkout/.env" && -f "$checkout/.env.stand" && -f "$checkout/infrastructure/docker/compose.stand.yml" ]]; then
  compose_file="${PANEL_COMPOSE_FILE:-infrastructure/docker/compose.stand.yml}"
  env_files="${PANEL_COMPOSE_ENV_FILES:-.env.stand,.release.env}"
else
  compose_file="${PANEL_COMPOSE_FILE:-infrastructure/docker/compose.yml}"
  env_files="${PANEL_COMPOSE_ENV_FILES:-.env}"
fi

# Prints PATH (relative to the directory BASE, itself relative to the checkout) as a
# normalised checkout-relative path, or fails when it is empty, absolute or leaves the
# checkout. NAME (the third argument) is what the error message blames.
checkout_path() {
  local base="$1" path="$2" relative
  [[ -n "$path" ]] || die "${3} has an empty entry"
  [[ "$path" != /* ]] || die "${3}: ${path} is absolute; inputs are paths inside the checkout"
  relative="$(realpath -ms --relative-to="$checkout" "$checkout/$base/$path")"
  [[ "$relative" != .. && "$relative" != ../* ]] || die "${3}: ${path} is outside the checkout"
  printf '%s\n' "$relative"
}
# Prints the compose files FILE names in `extends: { file: … }` and `include:` entries, as
# written. A form this parser cannot follow (block-style `extends:`, `env_file:`,
# `project_directory:`) names a file the mirror would not carry, so it is refused.
compose_references() {
  if grep -qE '^[[:space:]]*(extends:[[:space:]]*$|env_file:|project_directory:)' "$checkout/$1"; then
    die "$1 uses env_file, project_directory or a block-style extends, which the mirror does not follow"
  fi
  sed -nE 's/.*extends:[[:space:]]*\{.*file:[[:space:]]*([^,}[:space:]]+).*/\1/p' "$checkout/$1"
  awk '/^include:/ { inside = 1; next } /^[^[:space:]#]/ { inside = 0 }
    inside && /^[[:space:]]*-[[:space:]]/ { sub(/^[[:space:]]*-[[:space:]]*(path:[[:space:]]*)?/, ""); print }' "$checkout/$1"
}

# Every input, checkout-relative, with the mode of its copy: compose files and restore.sh
# are read by root only but carry no secret (0644), env files hold the stand's secrets (0600).
declare -A modes=()
file="$(checkout_path . "$compose_file" PANEL_COMPOSE_FILE)"
compose_files=("$file")
modes["$file"]=0644
for ((i = 0; i < ${#compose_files[@]}; i++)); do
  file="${compose_files[$i]}"
  [[ -f "$checkout/$file" ]] || die "compose file $file is missing in $checkout"
  references="$(compose_references "$file")"
  while IFS= read -r reference; do
    [[ -n "$reference" ]] || continue
    reference="$(checkout_path "$(dirname "$file")" "${reference//[\"\']/}" "$file")"
    [[ -v "modes[$reference]" ]] || { modes["$reference"]=0644; compose_files+=("$reference"); }
  done <<< "$references"
done
modes[infrastructure/operations/restore.sh]=0644
IFS=',' read -r -a env_list <<< "${env_files},"
for env_file in "${env_list[@]}"; do
  env_file="$(checkout_path . "$env_file" PANEL_COMPOSE_ENV_FILES)"
  modes["$env_file"]=0600
done

# The mirror's parent, the mirror ("") and every directory above an input, the last two
# as "/<relative path>". A symlinked input is refused: root would copy what it points at.
directories=("")
for file in "${!modes[@]}"; do
  [[ -f "$checkout/$file" ]] || die "$file is missing in $checkout"
  [[ "$(realpath -e "$checkout/$file")" == "$checkout/$file" ]] || die "$file is a symlink or lies under one"
  parent="$(dirname "$file")"
  while [[ "$parent" != . ]]; do directories+=("/$parent"); parent="$(dirname "$parent")"; done
done
staged=()
trap 'rm -f "${staged[@]}"' EXIT
install -d -o root -g root -m 0755 "$(dirname "$target")"
while IFS= read -r directory; do
  install -d -o root -g root -m 0755 "$target$directory"
done < <(printf '%s\n' "${directories[@]}" | sort -u)
# `cp -P` never follows a symlink, so an input swapped for one after the check above is
# staged as a symlink and refused instead of copying what it points at.
for file in "${!modes[@]}"; do
  staged+=("$target/$file.sync.$$")
  cp -P "$checkout/$file" "$target/$file.sync.$$"
  [[ -f "$target/$file.sync.$$" && ! -L "$target/$file.sync.$$" ]] || die "$file changed into a symlink while it was copied"
  chown root:root "$target/$file.sync.$$"
  chmod "${modes[$file]}" "$target/$file.sync.$$"
done
for file in "${!modes[@]}"; do
  mv -f "$target/$file.sync.$$" "$target/$file"
done
staged=()
while IFS= read -r -d '' existing; do
  [[ -v "modes[${existing#"$target"/}]" ]] || rm -f "$existing"
done < <(find "$target" -mindepth 1 ! -type d -print0)
find "$target" -mindepth 1 -type d -empty -delete
