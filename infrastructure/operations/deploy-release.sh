#!/usr/bin/env bash
# Releases the checked-out commit to the stand. deploy.yml runs it on the stand
# host (the `squad-deploy` runner) from a checkout of RELEASE_SHA, after
# `docker buildx bake --load release` built squad-panel/<image>:<RELEASE_SHA>.
#
# Each image is re-tagged by its content (squad-panel/<image>:img-<image id>):
# an unchanged service keeps the same reference, so infrastructure/operations/deploy-stand.sh
# recreates only the containers whose image really changed. The checkout is
# then synced into the compose project directory (env files, data and the
# release records stay) and infrastructure/operations/deploy-stand.sh takes over from there.
# It refuses to sync over a Caddyfile that was edited on the host since the last release.
#
# Environment:
#   RELEASE_SHA     required: the 40-hex commit being released (the checkout's HEAD)
#   PANEL_APP_DIR   compose project directory (default ~/apps/squad-admin-panel)
set -euo pipefail

app_dir="${PANEL_APP_DIR:-$HOME/apps/squad-admin-panel}"
sha="${RELEASE_SHA:-}"

fatal() {
  echo "fatal: $*" >&2
  exit 1
}

[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || fatal "RELEASE_SHA must be a full 40-character SHA (got '${sha}')"
src_dir="$(git rev-parse --show-toplevel)"
head="$(git -C "$src_dir" rev-parse HEAD)"
[[ "$head" == "$sha" ]] || fatal "the checkout is at '${head}', expected ${sha}"
# The app directory is a deploy target, not a checkout: the sync below never
# touches a .git there, so its history and remote drift from the synced tree and
# git commands in it misreport the release or undo it.
[[ ! -e "$app_dir/.git" ]] ||
  fatal "${app_dir} holds a .git directory but is a deploy target, not a checkout; move it aside (mkdir -p ~/backups && mv ${app_dir}/.git ~/backups/) and redeploy"

# The sync below replaces the app directory's Caddyfile with the tracked one, so an
# edit made on the host (a site added by hand) would vanish at the next deploy. The last
# release recorded the hash of the file it synced; a file that no longer matches it was
# edited in place, and the edit has to move into git first.
caddyfile="infrastructure/caddy/Caddyfile"
recorded_caddyfile_sha="$(sed -n 's/^CADDYFILE_SHA=//p' "$app_dir/.release.env" 2>/dev/null | tail -n 1)"
if [[ -n "$recorded_caddyfile_sha" && -f "$app_dir/$caddyfile" ]]; then
  live_caddyfile_sha="$(sha256sum < "$app_dir/$caddyfile" | cut -d' ' -f1)"
  # A file equal to the one this release ships has nothing to lose: an interrupted sync that already
  # copied it leaves the old record behind, and refusing then would block every redeploy.
  if [[ "$live_caddyfile_sha" != "$recorded_caddyfile_sha" ]] && ! cmp -s "$src_dir/$caddyfile" "$app_dir/$caddyfile"; then
    diff -u --label "release ${sha:0:12}" --label "host ${app_dir}/${caddyfile}" "$src_dir/$caddyfile" "$app_dir/$caddyfile" >&2 || true
    fatal "${app_dir}/${caddyfile} was edited on the host (its hash differs from the CADDYFILE_SHA of the last release); the lines marked + above would be removed by this deploy. Add them to ${caddyfile} in git, or restore the file, and redeploy"
  fi
fi

declare -A images
for image in web caddy; do
  id="$(docker image inspect --format '{{.Id}}' "squad-panel/${image}:${sha}" 2>/dev/null)" ||
    fatal "squad-panel/${image}:${sha} is not on this host; build it with infrastructure/docker/docker-bake.hcl first"
  [[ "$id" =~ ^sha256:([0-9a-f]{64})$ ]] || fatal "squad-panel/${image}:${sha} has an unexpected id '${id}'"
  images[$image]="squad-panel/${image}:img-${BASH_REMATCH[1]:0:20}"
  docker tag "$id" "${images[$image]}"
  docker image rm "squad-panel/${image}:${sha}" >/dev/null
done

echo "==> Syncing ${sha} into ${app_dir}"
mkdir -p "$app_dir"
rsync -a --delete \
  --exclude '.git' --exclude 'node_modules' --exclude '.next' \
  --exclude 'data' --exclude 'dist' --exclude '.env' --exclude '.env.*' \
  --exclude '.release*' \
  "$src_dir/" "$app_dir/"

cd "$app_dir"
exec env \
  APP_DIR="$app_dir" \
  RELEASE_SHA="$sha" \
  WEB_IMAGE="${images[web]}" \
  CADDY_IMAGE="${images[caddy]}" \
  bash infrastructure/operations/deploy-stand.sh
