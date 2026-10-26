#!/usr/bin/env bash
# rebuild.sh — tear down all containers and data, then bootstrap from scratch.
#
# Usage: sudo ./infrastructure/operations/rebuild.sh
#
# This is a DESTRUCTIVE operation: it drops the database, Redis, Caddy certs,
# per-server configs/saves, uploaded media, and the ~12 GB SteamCMD depot cache.
# Only .env secrets, the host bridge and the local backups (data/backup-repo, the
# restic repository, and data/backup-dump) are preserved; a second, explicit
# confirmation is required to delete the backups too, as in uninstall.sh.

set -Eeuo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DATA_DIR="${REPO}/data"

# ── colors ──────────────────────────────────────────────────────────────────

if [[ -t 1 ]]; then
  C_RST=$'\e[0m'; C_BOLD=$'\e[1m'; C_RED=$'\e[31m'; C_GREEN=$'\e[32m'
  C_YELLOW=$'\e[33m'; C_CYAN=$'\e[36m'; C_DIM=$'\e[2m'
else
  C_RST=''; C_BOLD=''; C_RED=''; C_GREEN=''; C_YELLOW=''; C_CYAN=''; C_DIM=''
fi

die() { printf '\n%bERROR:%b %s\n' "${C_RED}" "${C_RST}" "$1" >&2; exit 1; }
log() { printf '  %b✓%b %s\n' "${C_GREEN}" "${C_RST}" "$1"; }

# ── guards ──────────────────────────────────────────────────────────────────

[[ "$(id -u)" -eq 0 ]] || die "run as root: sudo ./infrastructure/operations/rebuild.sh"

cat <<WARN

${C_BOLD}${C_RED}▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄${C_RST}
${C_BOLD}${C_RED}║${C_RST}   ${C_BOLD}REBUILD${C_RST} — this destroys ${C_BOLD}all panel data${C_RST}:                        ${C_BOLD}${C_RED}║${C_RST}
${C_BOLD}${C_RED}║${C_RST}     - PostgreSQL database (users, servers, audit log)          ${C_BOLD}${C_RED}║${C_RST}
${C_BOLD}${C_RED}║${C_RST}     - Redis state (streams, cache)                             ${C_BOLD}${C_RED}║${C_RST}
${C_BOLD}${C_RED}║${C_RST}     - Caddy TLS certificates                                  ${C_BOLD}${C_RED}║${C_RST}
${C_BOLD}${C_RED}║${C_RST}     - Per-server configs and saves                             ${C_BOLD}${C_RED}║${C_RST}
${C_BOLD}${C_RED}║${C_RST}     - Uploaded media                                           ${C_BOLD}${C_RED}║${C_RST}
${C_BOLD}${C_RED}║${C_RST}     - SteamCMD depot cache (~12 GB)                            ${C_BOLD}${C_RED}║${C_RST}
${C_BOLD}${C_RED}║${C_RST}                                                                ${C_BOLD}${C_RED}║${C_RST}
${C_BOLD}${C_RED}║${C_RST}   ${C_DIM}Preserved: .env secrets, host bridge, local backups${C_RST}         ${C_BOLD}${C_RED}║${C_RST}
${C_BOLD}${C_RED}║${C_RST}   ${C_DIM}(backup-repo/ and backup-dump/) unless you confirm below.${C_RST}    ${C_BOLD}${C_RED}║${C_RST}
${C_BOLD}${C_RED}▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀${C_RST}

WARN

read -r -p "  Type 'rebuild' to confirm: " answer
[[ "$answer" == "rebuild" ]] || { echo "  Aborted."; exit 0; }

# The restic repository is the only disaster-recovery copy of the panel:
# it survives unless the operator explicitly asks for it to go as well.
WIPE_BACKUPS=0
read -r -p "  ALSO delete the local backups (backup-repo/, backup-dump/ — cannot be undone)? Type 'delete-backups' or press Enter to keep them: " backup_answer || backup_answer=""
[[ "$backup_answer" == "delete-backups" ]] && WIPE_BACKUPS=1

echo

# ── step 1: stop everything ────────────────────────────────────────────────

printf '%b[1/6]%b Stopping containers...\n' "${C_CYAN}${C_BOLD}" "${C_RST}"
cd "${REPO}"
# infrastructure/docker/compose.yml; an install whose .env predates COMPOSE_FILE finds it too.
export COMPOSE_FILE="${COMPOSE_FILE:-infrastructure/docker/compose.yml}"
docker compose down --remove-orphans 2>/dev/null || true
log "containers stopped"

# ── step 2: remove docker volumes ──────────────────────────────────────────

printf '%b[2/6]%b Removing Docker volumes...\n' "${C_CYAN}${C_BOLD}" "${C_RST}"
docker compose down -v 2>/dev/null || true
log "compose volumes removed"

# ── step 3: wipe data directories ──────────────────────────────────────────
# Destroys everything, depot included, but keeps backup-repo/ and backup-dump/
# unless WIPE_BACKUPS=1 (the banner above says so); servers/
# is recreated with the permissions install-host-bridge.sh gives it (0750)
# so a fresh stack doesn't start against directories with the wrong mode.

# Every directory here backs a bind-mounted volume, so each one is recreated
# empty even when it did not exist yet: a missing bind source stops the stack.
printf '%b[3/6]%b Wiping all data directories...\n' "${C_CYAN}${C_BOLD}" "${C_RST}"
for sub in postgres18 redis caddy-data caddy-config backup-repo backup-dump depot media; do
  case "${sub}" in
    backup-repo | backup-dump)
      if [[ "${WIPE_BACKUPS}" -ne 1 ]]; then
        mkdir -p "${DATA_DIR}/${sub}"
        log "kept ${sub}/ (local backups)"
        continue
      fi
      ;;
  esac
  rm -rf "${DATA_DIR:?}/${sub:?}"
  mkdir -p "${DATA_DIR}/${sub}"
  log "wiped ${sub}/"
done
if [[ -d "${DATA_DIR}/servers" ]]; then
  rm -rf "${DATA_DIR:?}/servers/"*
  mkdir -p "${DATA_DIR}/servers/configs" "${DATA_DIR}/servers/saved"
  chmod 0750 "${DATA_DIR}/servers/configs" "${DATA_DIR}/servers/saved"
  log "wiped servers/ contents"
fi

# ── step 4: re-bind the squad-depot Docker volume ─────────────────────────

# Recreated exactly as install-host-bridge.sh creates it. Left removed, the
# bridge's first depot update would create a plain volume under
# /var/lib/docker, while the bridge and the API read ${DATA_DIR}/depot.
printf '%b[4/6]%b Re-binding squad-depot Docker volume...\n' "${C_CYAN}${C_BOLD}" "${C_RST}"
docker volume rm squad-depot 2>/dev/null && log "squad-depot volume removed" || log "squad-depot volume not found (ok)"
docker volume create \
  --driver local \
  --opt type=none --opt o=bind --opt device="${DATA_DIR}/depot" \
  squad-depot >/dev/null
log "squad-depot volume bound to ${DATA_DIR}/depot"

# ── step 5: rebuild images ─────────────────────────────────────────────────

printf '%b[5/6]%b Rebuilding Docker images (no cache)...\n' "${C_CYAN}${C_BOLD}" "${C_RST}"
docker compose build --no-cache --progress=plain
log "images rebuilt"

# ── step 6: bring stack up ─────────────────────────────────────────────────

printf '%b[6/6]%b Starting stack...\n' "${C_CYAN}${C_BOLD}" "${C_RST}"
docker compose up -d
log "containers started"

# ── wait for healthy ───────────────────────────────────────────────────────

# Resolve the actual container id for a compose service by name, not by
# guessing the project-prefixed container name (which only matches when the
# repo directory happens to be named "squad-admin-panel").
compose_container() { docker compose ps -q "$1" 2>/dev/null | head -n1; }

printf '\n  Waiting for health checks (up to 3 min)...\n'
DEADLINE=$(( $(date +%s) + 180 ))
while [[ $(date +%s) -lt $DEADLINE ]]; do
  api_cid=$(compose_container api)
  mig_cid=$(compose_container migrator)
  API_HEALTH=$([[ -n "$api_cid" ]] && docker inspect -f '{{.State.Health.Status}}' "$api_cid" 2>/dev/null || echo 'pending')
  MIG_STATE=$([[ -n "$mig_cid" ]] && docker inspect -f '{{.State.Status}}' "$mig_cid" 2>/dev/null || echo 'running')
  MIG_RC=$([[ -n "$mig_cid" ]] && docker inspect -f '{{.State.ExitCode}}' "$mig_cid" 2>/dev/null || echo '?')
  if [[ "$API_HEALTH" == "healthy" && "$MIG_STATE" == "exited" && "$MIG_RC" == "0" ]]; then
    break
  fi
  sleep 3
done

api_cid=$(compose_container api)
API_HEALTH=$([[ -n "$api_cid" ]] && docker inspect -f '{{.State.Health.Status}}' "$api_cid" 2>/dev/null || echo '?')
if [[ "$API_HEALTH" == "healthy" ]]; then
  APP_DOMAIN=$(grep '^APP_DOMAIN=' "${REPO}/.env" | cut -d= -f2)
  cat <<DONE

${C_BOLD}${C_GREEN}▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄${C_RST}
${C_BOLD}${C_GREEN}║${C_RST}   ${C_BOLD}Rebuild complete.${C_RST} Fresh database, first user claims Owner.   ${C_BOLD}${C_GREEN}║${C_RST}
${C_BOLD}${C_GREEN}▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀${C_RST}

  ${C_BOLD}Open${C_RST}  ${C_CYAN}https://${APP_DOMAIN}/${C_RST}

DONE
else
  printf '\n  %b⚠%b  Stack may still be starting. Check: docker compose ps\n\n' "${C_YELLOW}" "${C_RST}"
fi
