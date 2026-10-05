#!/bin/bash
# backup-check — periodic restic integrity check of the backup repository.
#
# The backup service runs it as POST_COMMANDS_SUCCESS, i.e. after every
# successful snapshot and retention pass (see docker/compose.yml and
# docker/compose.stand.yml). The base image's own `check` job cannot be used:
# it is mutually exclusive with BACKUP_CRON in one container and swallows a
# failed check (it exits 0).
#
# A check reads the repository structure and a fraction of the pack data
# (`restic check --read-data-subset`), so a weekly 5% run walks the whole
# repository about every 20 weeks without re-reading it nightly.
#
# Environment:
#   BACKUP_CHECK_WEEKDAY            ISO weekday (1 = Monday .. 7 = Sunday, UTC)
#                                   on which the check runs (default 7), `every`
#                                   to check after every backup, `off` to skip
#   BACKUP_CHECK_READ_DATA_SUBSET   value of --read-data-subset (default 5%)
#   BACKUP_CHECK_STATUS_FILE        failure marker the container healthcheck
#                                   reads (default /tmp/backup-check-failed)
#   BACKUP_LOCK_FILE                the base image's backup lock (default
#                                   /run/lock/backup.lock)
#
# Exit 0: the check passed or was not due. Exit 1: the check failed or the
# configuration is invalid. The failure is logged as a `BACKUP_CHECK_FAILED`
# line on stderr, makes the backup run exit non-zero (the panel's manual
# backup reports it as a failed run) and marks the container unhealthy until
# the next passing check.
set -uo pipefail

weekday_setting="${BACKUP_CHECK_WEEKDAY:-7}"
read_data_subset="${BACKUP_CHECK_READ_DATA_SUBSET:-5%}"
status_file="${BACKUP_CHECK_STATUS_FILE:-/tmp/backup-check-failed}"
lock_file="${BACKUP_LOCK_FILE:-/run/lock/backup.lock}"

# The base image's `backup` script aborts on a failing post command before it
# removes its lock file, which would make every later run skip itself.
fail() {
  echo "BACKUP_CHECK_FAILED: $*" >&2
  touch "$status_file"
  rm -f "$lock_file"
  exit 1
}

case "$weekday_setting" in
  off)
    echo "restic check disabled (BACKUP_CHECK_WEEKDAY=off)"
    exit 0
    ;;
  every) ;;
  [1-7])
    today="$(date -u +%u)"
    if [[ "$today" != "$weekday_setting" ]]; then
      echo "restic check not due today (runs on ISO weekday ${weekday_setting}, today is ${today})"
      exit 0
    fi
    ;;
  *) fail "BACKUP_CHECK_WEEKDAY must be 1-7, every or off (got '${weekday_setting}')" ;;
esac

echo "Starting restic check (--read-data-subset=${read_data_subset}) at $(date -u +"%Y-%m-%d %H:%M:%S")"
if ! restic check --read-data-subset="$read_data_subset"; then
  fail "restic check reported repository errors; snapshots may be unrestorable"
fi
rm -f "$status_file"
echo "BACKUP_CHECK_OK"
