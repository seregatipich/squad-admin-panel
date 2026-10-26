#!/usr/bin/env bash
# squad-config-push: sends masked copies of one Squad server's config files to
# the panel, which shows them read-only (issue #212). The panel never connects
# to this host; this script is the only channel, and it only ever reads.
#
# Configuration comes from the environment, which the systemd unit
# squad-config-push@<instance>.service loads from
# /etc/squad-config-push/<instance>.env:
#   CONFIG_DIR  the server's SquadGame/ServerConfig directory
#   PANEL_URL   the panel's public https:// URL (PANEL_PUBLIC_URL)
#   TOKEN_FILE  file holding the push token minted in the panel (root, 0600)
#
# Only the allowlisted *.cfg names below are read (never License.cfg, never
# backups such as Server.cfg.bak, never symlinks). Before anything leaves the
# host, the value of every Password= line of Rcon.cfg and every credential in a
# remote-list URL (token=, key=, ..., user:password@) is replaced with ********;
# the panel masks again on arrival. The token travels in a header read by curl
# from stdin, so it never shows up in the process list.
#
# Prints one line per run and exits non-zero when the push did not land.
# Needs bash, jq (1.6 or later) and curl. Installation and rollback:
# docs/operations/config-snapshot-push.md.
set -euo pipefail

readonly INGEST_PATH=/api/v1/public/config-snapshots
readonly MASK='********'
# Keep in step with SNAPSHOT_FILES in apps/api/src/lib/config-snapshots.ts
# (ALLOWED_CONFIG_FILES without License.cfg); scripts/squad-config-push.test.ts
# fails when the two lists differ.
readonly FILES=(
  Admins.cfg
  Bans.cfg
  CustomOptions.cfg
  ExcludedFactions.cfg
  ExcludedLayers.cfg
  ExcludedLevels.cfg
  LayerRotation.cfg
  LayerVoting.cfg
  LayerVotingLowPlayers.cfg
  LayerVotingNight.cfg
  LevelRotation.cfg
  MOTD.cfg
  Rcon.cfg
  RemoteAdminListHosts.cfg
  RemoteBanListHosts.cfg
  Server.cfg
  ServerMessages.cfg
  VoteConfig.cfg
)

fail() {
  printf 'squad-config-push: %s\n' "$*"
  exit 1
}

: "${CONFIG_DIR:?CONFIG_DIR is not set}"
: "${PANEL_URL:?PANEL_URL is not set}"
: "${TOKEN_FILE:?TOKEN_FILE is not set}"

[[ $PANEL_URL == https://* ]] || fail "PANEL_URL must start with https://"
[[ -d $CONFIG_DIR ]] || fail "CONFIG_DIR $CONFIG_DIR is not a directory"
[[ -r $TOKEN_FILE ]] || fail "TOKEN_FILE $TOKEN_FILE is not readable"
IFS= read -r token <"$TOKEN_FILE" || [[ -n ${token:-} ]] || fail "TOKEN_FILE $TOKEN_FILE is empty"
token=${token%$'\r'}
[[ $token =~ ^[A-Za-z0-9_-]+$ ]] || fail "TOKEN_FILE $TOKEN_FILE does not hold a push token"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
chmod 0700 "$work"

# jq filter that masks the secrets of one file: $name is the file name, the
# input is its content. Mirrors maskSnapshotSecrets in
# apps/api/src/lib/config-snapshots.ts; an empty Password= stays as it is.
# shellcheck disable=SC2016 # jq variables, not shell ones.
readonly MASK_FILTER='
  if $name == "Rcon.cfg" then
    split("\n")
    | map(sub("^(?<p>[ \t]*password[ \t]*=[ \t]*)(?<v>[^\r]*[^ \t\r][^\r]*)(?<cr>\r?)$";
              "\(.p)\($mask)\(.cr)"; "i"))
    | join("\n")
  elif $name == "RemoteAdminListHosts.cfg" or $name == "RemoteBanListHosts.cfg" then
    gsub("(?<p>[?&](token|key|apikey|api_key|access_token|secret|password)=)[^&#\\s]+";
         "\(.p)\($mask)"; "i")
    | gsub("(?<p>\\b[a-z][a-z0-9+.-]*://[^/@\\s:]*:)[^/@\\s]+@"; "\(.p)\($mask)@"; "i")
  else . end'

sent=0
for name in "${FILES[@]}"; do
  path=$CONFIG_DIR/$name
  [[ -f $path && ! -L $path && -r $path ]] || continue
  jq -n --arg name "$name" --arg mask "$MASK" --rawfile content "$path" \
    "{name: \$name, content: (\$content | $MASK_FILTER)}" >>"$work/files.jsonl"
  sent=$((sent + 1))
done
((sent > 0)) || fail "no config files found in $CONFIG_DIR"
jq -s '{files: .}' "$work/files.jsonl" >"$work/payload.json"

url=${PANEL_URL%/}$INGEST_PATH
status=0
http_code=$(
  printf 'header = "Authorization: Bearer %s"\n' "$token" |
    curl --config - --fail --silent --show-error --max-time 30 --proto '=https' \
      --request PUT --header 'Content-Type: application/json' \
      --data-binary "@$work/payload.json" --output "$work/response.json" \
      --write-out '%{http_code}' "$url" 2>"$work/curl.err"
) || status=$?
if ((status != 0)); then
  fail "push of $sent files to $url failed (curl exit $status, HTTP ${http_code:-none}): $(tr '\n' ' ' <"$work/curl.err")"
fi

jq -r --argjson sent "$sent" --arg url "$url" \
  '"squad-config-push: pushed \($sent) files to \($url): stored \(.stored_versions | length) (\(.stored_versions | join(", "))), unchanged \(.unchanged | length), ignored \(.ignored | length)"' \
  "$work/response.json" || fail "push to $url landed but the response was not understood"
