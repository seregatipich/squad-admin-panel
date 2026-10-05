#!/usr/bin/env bash
# test-migration-lint.sh — fail when a Drizzle migration breaks one of the
# rules in docs/operations/migrations.md ("Writing a migration"):
#
# 1. No explicit transaction control (#1068). drizzle-orm's migrate() runs all
#    pending migrations inside one transaction; a top-level `BEGIN;`/`COMMIT;`
#    commits it early and leaves every later migration in autocommit, so a
#    failure half-way leaves a partially applied schema with no journal row.
#    Migrations 0008–0020 predate the rule; applied files are never edited,
#    so they are grandfathered by name.
# 2. CHECK constraints on the large partitioned tables are added `NOT VALID`
#    (#1330). A plain `ADD CONSTRAINT … CHECK` validates every partition under
#    an ACCESS EXCLUSIVE lock held until the migration transaction commits;
#    `NOT VALID` plus a separate `VALIDATE CONSTRAINT` (SHARE UPDATE EXCLUSIVE)
#    does not block writes. Migrations up to 0118 are grandfathered.
# 3. New migrations (0139 and later; everything before is the grandfathered
#    baseline) do not build an index on, or rewrite rows of, a large table
#    inside the migration transaction (issue: migration lock safety). Every
#    pending migration of a deploy runs in ONE transaction, so a plain
#    `CREATE INDEX` holds a SHARE lock on `events`, `diagnostic_events`,
#    `combat_events`, `chat_messages`, `audit_log` or `players` (blocking every
#    write) for the whole build, an unbounded `UPDATE`/`DELETE` holds its row
#    locks and WAL until commit, and `CONCURRENTLY` cannot run there at all.
#    Such work belongs in a batched out-of-band job or a maintenance window
#    (docs/operations/migrations.md, "Large tables"). A migration that really
#    needs it says so with a `-- migration-lint: allow <reason>` line. Not
#    flagged: `CREATE INDEX ... ON ONLY` (metadata only; the per-partition
#    indexes are separate tables), a table created in the same file, and an
#    UPDATE/DELETE whose statement has a `LIMIT` (one batch).
# 4. The journal (meta/_journal.json) and the .sql files agree. Two branches
#    that each add a migration collide on the journal tail; resolving that by
#    keeping both sides can leave two files sharing one number, a file with no
#    journal entry (never applied) or an entry with no file, a duplicated tag or
#    idx, or an entry whose `when` is not later than the previous one's. The
#    last case is silent in production: drizzle-orm applies only entries newer
#    than the latest applied `when`, so an older one is skipped without error.
#
# The script first proves each rule fires on a known-bad fixture, then scans
# packages/db/drizzle. Exit 0 = clean; exit 1 = a violation (or a rule that no
# longer fires).
set -uo pipefail

repo_root=$(cd "$(dirname "$0")/.." && pwd)

TRANSACTION_GRANDFATHERED=(
  0008_steam_only_auth.sql
  0009_panel_rbac.sql
  0010_drop_servers_org_id.sql
  0011_servers_is_canary.sql
  0012_host_manage_permission.sql
  0014_role_access_flags_and_squad_perms.sql
  0015_reseed_roles_squad.sql
  0020_uuid_player_id.sql
)
LAST_UNCHECKED_CONSTRAINT_MIGRATION=118
LARGE_PARTITIONED_TABLES='events|chat_messages|combat_events|diagnostic_events|bonus_transactions|player_sessions'
# Migrations up to this number predate the large-table rule and are never edited.
LAST_UNCHECKED_LARGE_TABLE_MIGRATION=138
LARGE_TABLES='events|diagnostic_events|combat_events|chat_messages|audit_log|players'

# Prints one line per violation in the migrations under "$1".
lint_migrations() {
  local dir=$1 file name number
  for file in "$dir"/*.sql; do
    [[ -e "$file" ]] || continue
    name=$(basename "$file")
    number=$((10#${name%%_*}))

    if [[ ! " ${TRANSACTION_GRANDFATHERED[*]} " == *" $name "* ]]; then
      grep -niE '^[[:space:]]*(BEGIN|COMMIT|ROLLBACK|START[[:space:]]+TRANSACTION|END)[[:space:]]*(TRANSACTION|WORK)?[[:space:]]*;' "$file" |
        grep -viE '^[0-9]+:[[:space:]]*END[[:space:]]*;' |
        sed "s|^|$name:transaction control: |"
    fi

    if ((number > LAST_UNCHECKED_CONSTRAINT_MIGRATION)); then
      # One statement per record: join lines, split on ';'.
      tr '\n' ' ' <"$file" | tr ';' '\n' |
        grep -iE "ALTER[[:space:]]+TABLE[[:space:]]+(ONLY[[:space:]]+)?(IF[[:space:]]+EXISTS[[:space:]]+)?(public\.)?($LARGE_PARTITIONED_TABLES)[[:space:]].*ADD[[:space:]]+CONSTRAINT[[:space:]].*CHECK" |
        grep -viE 'NOT[[:space:]]+VALID' |
        sed -E "s/[[:space:]]+/ /g; s|^|$name:CHECK without NOT VALID: |"
    fi
  done
}

# Prints one line per large-table index build or unbatched row rewrite in the
# migrations numbered above LAST_UNCHECKED_LARGE_TABLE_MIGRATION under "$1",
# unless the file carries `-- migration-lint: allow <reason>`.
lint_large_tables() {
  local dir=$1 file name number statement table created
  for file in "$dir"/*.sql; do
    [[ -e "$file" ]] || continue
    name=$(basename "$file")
    number=$((10#${name%%_*}))
    ((number > LAST_UNCHECKED_LARGE_TABLE_MIGRATION)) || continue
    grep -qE -- '--[[:space:]]*migration-lint:[[:space:]]*allow[[:space:]]+[^[:space:]]' "$file" && continue

    created=" $(sed 's/--.*$//' "$file" | tr '\n' ' ' | tr ';' '\n' |
      grep -ioE "CREATE[[:space:]]+TABLE[[:space:]]+(IF[[:space:]]+NOT[[:space:]]+EXISTS[[:space:]]+)?(public\.)?[a-z_0-9]+" |
      sed -E 's/.*[[:space:].]//' | tr '[:upper:]\n' '[:lower:] ') "
    # One statement per record: drop comments, join lines, split on ';'.
    while IFS= read -r statement; do
      statement=$(sed -E 's/[[:space:]]+/ /g' <<<"$statement")
      table=$(grep -ioE "^ *CREATE (UNIQUE )?INDEX (CONCURRENTLY )?(IF NOT EXISTS )?([^ ]+ )?ON (public\.)?($LARGE_TABLES)[ (]" <<<"$statement" |
        sed -E 's/[ (]$//; s/.*[ .]//' | tr '[:upper:]' '[:lower:]')
      if [[ -n "$table" && "$created" != *" $table "* ]]; then
        echo "$name:CREATE INDEX on large table $table (build it out of band, or add a migration-lint allow marker): $statement"
        continue
      fi
      [[ "$statement" =~ [Ll][Ii][Mm][Ii][Tt] ]] && continue
      table=$(sed -E 's/FOR UPDATE( OF [a-z_]+)?//Ig' <<<"$statement" |
        grep -ioE "(^|[^a-z_])(UPDATE (ONLY )?|DELETE FROM (ONLY )?)(public\.)?($LARGE_TABLES)( |$)" | head -n 1 | sed -E 's/ $//; s/.*[ .]//' | tr '[:upper:]' '[:lower:]')
      if [[ -n "$table" && "$created" != *" $table "* ]]; then
        echo "$name:unbatched UPDATE/DELETE on large table $table (backfill in batches out of band, or add a migration-lint allow marker): $statement"
      fi
    done < <(sed 's/--.*$//' "$file" | tr '\n' ' ' | tr ';' '\n')
  done
}

# Prints one line per disagreement between the .sql files under "$1" and its
# meta/_journal.json, as "<name>:<problem>".
lint_journal() {
  local dir=$1 journal="$1/meta/_journal.json" file name tag tags
  if [[ ! -f "$journal" ]]; then
    echo "meta/_journal.json:missing"
    return
  fi
  tags=$(jq -r '.entries[].tag' "$journal")

  for file in "$dir"/*.sql; do
    [[ -e "$file" ]] || continue
    name=$(basename "$file" .sql)
    grep -qxF -- "$name" <<<"$tags" || echo "$name:migration file has no journal entry"
  done
  while IFS= read -r tag; do
    [[ -n "$tag" ]] || continue
    [[ -e "$dir/$tag.sql" ]] || echo "$tag:journal entry has no migration file"
  done <<<"$tags"

  for file in "$dir"/*.sql; do
    [[ -e "$file" ]] && basename "$file"
  done | cut -d_ -f1 | sort | uniq -d | sed 's|$|:more than one migration file uses this number|'
  jq -r '[.entries[].tag] | group_by(.) | .[] | select(length > 1) | .[0] + ":journal tag listed more than once"' "$journal"
  jq -r '[.entries[].idx] | group_by(.) | .[] | select(length > 1) | "idx " + (.[0] | tostring) + ":journal idx used by more than one entry"' "$journal"
  jq -r '.entries as $e | range(1; $e | length) | select($e[.].when <= $e[. - 1].when) | $e[.].tag + ":when is not later than the previous entry (drizzle skips it once a newer one is applied)"' "$journal"
}

fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
cat >"$fixture/0500_bad_transaction.sql" <<'SQL'
BEGIN;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS lint_probe text;
COMMIT;
SQL
cat >"$fixture/0501_bad_check.sql" <<'SQL'
ALTER TABLE chat_messages
  ADD CONSTRAINT lint_probe_chk CHECK (source <> '');
SQL
cat >"$fixture/0502_good.sql" <<'SQL'
CREATE OR REPLACE FUNCTION lint_probe() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RETURN NEW;
END;
$$;
--> statement-breakpoint
ALTER TABLE chat_messages
  ADD CONSTRAINT lint_probe_chk CHECK (source <> '') NOT VALID;
--> statement-breakpoint
ALTER TABLE chat_messages VALIDATE CONSTRAINT lint_probe_chk;
SQL

self_test=$(lint_migrations "$fixture")
expected_hits=(
  '0500_bad_transaction.sql:transaction control: 1:BEGIN;'
  '0500_bad_transaction.sql:transaction control: 3:COMMIT;'
  '0501_bad_check.sql:CHECK without NOT VALID:'
)
for hit in "${expected_hits[@]}"; do
  if [[ "$self_test" != *"$hit"* ]]; then
    echo "FAIL: migration lint self-test did not report: $hit" >&2
    echo "$self_test" >&2
    exit 1
  fi
done
if [[ "$self_test" == *0502_good.sql* ]]; then
  echo "FAIL: migration lint self-test flagged a valid migration:" >&2
  echo "$self_test" >&2
  exit 1
fi

large="$fixture/large-tables"
mkdir -p "$large"
cat >"$large/0139_bad_index.sql" <<'SQL'
CREATE INDEX IF NOT EXISTS lint_probe_idx
  ON events (occurred_at);
SQL
cat >"$large/0140_bad_unique_index.sql" <<'SQL'
-- migration-lint: allow
CREATE UNIQUE INDEX lint_probe_idx ON public.players (steam_id64);
SQL
cat >"$large/0141_bad_update.sql" <<'SQL'
WITH resolved AS (SELECT id FROM chat_messages WHERE flagged IS NULL)
UPDATE chat_messages AS target SET flagged = false FROM resolved WHERE target.id = resolved.id;
SQL
cat >"$large/0142_bad_delete.sql" <<'SQL'
DELETE FROM audit_log WHERE created_at < now() - interval '1 year';
SQL
cat >"$large/0143_ok_allowed.sql" <<'SQL'
-- migration-lint: allow table is empty on every deployed stand until the feature ships
CREATE INDEX lint_probe_idx ON combat_events (occurred_at);
UPDATE diagnostic_events SET severity = 'info' WHERE severity IS NULL;
SQL
cat >"$large/0144_ok_new_table.sql" <<'SQL'
CREATE TABLE IF NOT EXISTS players (id uuid PRIMARY KEY, name text);
CREATE INDEX players_name_idx ON players (name);
UPDATE players SET name = '' WHERE name IS NULL;
SQL
cat >"$large/0145_ok_partition_indexes.sql" <<'SQL'
CREATE INDEX events_probe_idx ON ONLY events (kind);
CREATE INDEX events_p2026_10_probe_idx ON events_p2026_10 (kind);
ALTER INDEX events_probe_idx ATTACH PARTITION events_p2026_10_probe_idx;
SQL
cat >"$large/0146_ok_batched_and_small.sql" <<'SQL'
UPDATE chat_messages SET flagged = false
 WHERE id IN (SELECT id FROM chat_messages WHERE flagged IS NULL LIMIT 5000);
CREATE INDEX IF NOT EXISTS servers_name_idx ON servers (name);
UPDATE servers SET name = lower(name);
SELECT 1 FROM events FOR UPDATE;
-- CREATE INDEX commented_idx ON events (kind);
SQL
cat >"$large/0127_ok_grandfathered.sql" <<'SQL'
CREATE INDEX IF NOT EXISTS events_old_idx ON events (kind);
SQL

large_self_test=$(lint_large_tables "$large")
large_expected_hits=(
  '0139_bad_index.sql:CREATE INDEX on large table events'
  '0140_bad_unique_index.sql:CREATE INDEX on large table players'
  '0141_bad_update.sql:unbatched UPDATE/DELETE on large table chat_messages'
  '0142_bad_delete.sql:unbatched UPDATE/DELETE on large table audit_log'
)
for hit in "${large_expected_hits[@]}"; do
  if [[ "$large_self_test" != *"$hit"* ]]; then
    echo "FAIL: large-table lint self-test did not report: $hit" >&2
    echo "$large_self_test" >&2
    exit 1
  fi
done
if [[ "$large_self_test" == *_ok_* ]]; then
  echo "FAIL: large-table lint self-test flagged a valid migration:" >&2
  echo "$large_self_test" >&2
  exit 1
fi

mkdir -p "$fixture/journal-bad/meta" "$fixture/journal-good/meta"
touch "$fixture/journal-bad/0001_first.sql" "$fixture/journal-bad/0001_second.sql" \
  "$fixture/journal-bad/0002_orphan.sql"
cat >"$fixture/journal-bad/meta/_journal.json" <<'JSON'
{"entries":[
  {"idx":0,"when":100,"tag":"0001_first"},
  {"idx":1,"when":100,"tag":"0001_second"},
  {"idx":1,"when":300,"tag":"0003_ghost"}
]}
JSON
touch "$fixture/journal-good/0001_first.sql" "$fixture/journal-good/0002_second.sql"
cat >"$fixture/journal-good/meta/_journal.json" <<'JSON'
{"entries":[
  {"idx":0,"when":100,"tag":"0001_first"},
  {"idx":1,"when":200,"tag":"0002_second"}
]}
JSON

journal_self_test=$(lint_journal "$fixture/journal-bad")
journal_expected_hits=(
  '0002_orphan:migration file has no journal entry'
  '0003_ghost:journal entry has no migration file'
  '0001:more than one migration file uses this number'
  'idx 1:journal idx used by more than one entry'
  '0001_second:when is not later than the previous entry'
)
for hit in "${journal_expected_hits[@]}"; do
  if [[ "$journal_self_test" != *"$hit"* ]]; then
    echo "FAIL: migration journal lint self-test did not report: $hit" >&2
    echo "$journal_self_test" >&2
    exit 1
  fi
done
if [[ -n "$(lint_journal "$fixture/journal-good")" ]]; then
  echo "FAIL: migration journal lint self-test flagged a consistent journal:" >&2
  lint_journal "$fixture/journal-good" >&2
  exit 1
fi

violations=$(
  lint_migrations "$repo_root/packages/db/drizzle"
  lint_large_tables "$repo_root/packages/db/drizzle"
  lint_journal "$repo_root/packages/db/drizzle"
)
if [[ -n "$violations" ]]; then
  echo "FAIL: migration lint (see docs/operations/migrations.md, \"Writing a migration\"):" >&2
  echo "$violations" >&2
  exit 1
fi
echo "ok: migrations use no explicit transaction control, add large-table CHECKs NOT VALID, leave large-table indexes and backfills out of the migration transaction and match the journal"
