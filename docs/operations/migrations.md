# Migrations

Drizzle manages the schema through forward-only SQL migrations in `packages/db/drizzle/` (`NNNN_slug.sql`). The runner is `packages/db/src/migrate.ts`, executed by the `migrator` compose service before `api` starts. Other key files: `drizzle/meta/_journal.json` (applied order; written by `pnpm db:generate`, hand-edited only to resolve a merge collision), `drizzle/meta/<idx>_snapshot.json` (what `drizzle-kit generate` diffs the TypeScript schema against; the latest must match `src/schema/`, checked by `test/schema-snapshot.test.ts`), `src/generate-migration.ts` (`pnpm db:generate`), `src/migration-lock.ts` (advisory lock), `src/schema/`.

## Forward-only policy

There is no `down` path. `infrastructure/operations/rollback-stand.sh` and redeploying an older SHA never undo migrations, so **every migration must work with the release before it**: add columns with defaults, create tables, and drop what the previous release still reads only in a later release. Removal takes two releases: the first stops reading and writing the column or table (and removes it from the Drizzle schema, which names every column in `SELECT`s); the next drops it. Archive data you may still need before dropping it. To revert a shipped migration, write a new migration that undoes it at the SQL level and deploy it with the reverted application code.

Known exception: `0115_remove_bss_integration` dropped `players.role_lifecycle_event_id`, `panel_meta.vip_lifecycle_strict` and `vip_lifecycle_events` in the release that removed them from the schema, so no earlier release runs against a database that applied it; the `vip_lifecycle_events` history survives only in the `pg_dump` taken before it.

## Finding what a migration does

Migrations apply in journal order (`_journal.json`, by `when`), which is not always file-number order (`0049_clan_priority_expiry` is journal entry 53, after `0054_report_evidence`). Each file opens with a comment naming the ticket, what it changes and why it is safe for the previous release; `git log --follow -- packages/db/drizzle/<file>` shows when it landed.

## Adding a migration

1. Edit the schema under `packages/db/src/schema/` so it matches the database after the migration.
2. `pnpm db:generate <slug>` (lowercase letters, digits, `_`) builds `@squad/db`, diffs against the latest snapshot, writes `drizzle/NNNN_<slug>.sql` with the next free file number, appends the journal entry and writes `meta/<idx>_snapshot.json`. No database is needed; it prints `No schema changes` and writes nothing when schema equals snapshot. For SQL the schema cannot express (trigger, backfill, partition) use `--custom`: an empty file, snapshot carried over unchanged (change the schema TS first and run the plain form if the migration also changes what Drizzle models).
3. Finish the file: opening ticket comment, statements separated by `--> statement-breakpoint`, idempotent (`IF NOT EXISTS`, `DROP ... IF EXISTS` before `ADD`), plus hand-written DDL. Never edit the snapshot or journal to make a hand-written change fit. Drizzle cannot generate triggers, partitions or guards: write them straight into the migration and test them against the migrated database (cross-row invariants such as the `clans`/`clan_members` rules of 0022 and 0125 live only there).
4. Apply with `DATABASE_URL=postgres://admin:$PASS@127.0.0.1:5432/admin pnpm db:migrate` and cover the change with a test under `packages/db/test/`.
5. Commit the schema change, migration, journal and snapshot together.

Snapshots older than 0126 do not exist: `0126_snapshot.json` is the baseline taken from the TypeScript schema (`test/schema-ddl-parity.test.ts` keeps it equal to the migrated database for indexes and CHECKs). Never renumber or edit an applied migration file, not even a comment.

### Writing a migration

`bash scripts/test-migration-lint.sh` (run in CI) enforces:

- **No `BEGIN;` / `COMMIT;`.** `migrate()` runs every pending migration in one transaction; an explicit `COMMIT` would leave a failure half-way partially applied with no journal row. Migrations 0008-0020 are grandfathered.
- **Large partitioned tables** (`events`, `chat_messages`, `combat_events`, `diagnostic_events`, `bonus_transactions`, `player_sessions`, plus `audit_log` and `player_*history`): from migration 0143 on, any `ADD CONSTRAINT ... CHECK` / `FOREIGN KEY` (and `ADD COLUMN ... REFERENCES`) is flagged, `NOT VALID` or not, unless the file carries `-- migration-lint: allow <reason>`.
- **No index builds or row rewrites on large tables** (`events`, `diagnostic_events`, `combat_events`, `chat_messages`, `audit_log`, `players`; index builds also on `player_sessions`, `bonus_transactions`, `player_*history`), from 0139 on. Indexes on partitioned tables are built per partition: `CREATE INDEX ... ON ONLY parent`, one index per partition, then `ALTER INDEX ... ATTACH PARTITION`.
- **Journal and files agree** (no grandfathering): no file without an entry or the reverse, no shared number, no repeated `tag` or `idx`, and each `when` later than the previous entry's (silent in production otherwise, because `drizzle-orm` skips an entry older than the latest applied). When two branches each add a migration, the tail of `_journal.json` collides: on the branch that merges second, drop its migration, journal entry and snapshot, merge, and run `pnpm db:generate` again so the snapshot chain includes both.

### Large tables

`migrate()` applies everything pending in one transaction, so a plain `CREATE INDEX` holds a SHARE lock for the whole build (blocking inserts while api and workers run), `CREATE INDEX CONCURRENTLY` is rejected inside a transaction, and an unbounded `UPDATE`/`DELETE` backfill holds its row locks and WAL until commit. The lint fails a new migration with `CREATE [UNIQUE] INDEX ... ON <large table>` or an `UPDATE`/`DELETE` of one without a `LIMIT`. Instead:

- **Index:** ship it as a batched out-of-band job (per-partition `CREATE INDEX CONCURRENTLY`, then attach) or in a maintenance window with `SET lock_timeout`, and keep the migration for the schema change. `ON ONLY` parent indexes, indexes on tables created in the same file and on other tables are not flagged.
- **Backfill:** batches (`WHERE id IN (SELECT id ... LIMIT n)`) outside the migration, idempotent and resumable; one statement with a `LIMIT` counts as a batch.
- **Genuine need** (table provably empty or small everywhere, or a planned window): `-- migration-lint: allow <reason>`, reviewed like the rest of the diff.

Migrations 0144, 0146 and 0147 take the middle path for `combat_events` and `chat_messages`: an `ON ONLY` parent index plus a `DO` block that builds and attaches each existing partition's index (dynamic SQL, so the lint does not flag it). Each partition build holds a SHARE lock on that partition until commit, so run such a migration in a quiet window. Partitions attached later by `worker-event-partition` get the index from `ATTACH PARTITION`.

### `NOT VALID` does not avoid the lock

`ADD CONSTRAINT ... NOT VALID` plus `VALIDATE CONSTRAINT` avoids the long lock only when the two run in different transactions, which a migration cannot arrange. Measured on Postgres 18 inside one transaction:

| Statement(s) in one transaction | Locks held until commit |
|---|---|
| `ADD CONSTRAINT ... CHECK ... NOT VALID` | `AccessExclusiveLock` (blocks reads and writes) |
| the same, then `VALIDATE CONSTRAINT` | `AccessExclusiveLock`, and the scan runs under it |
| `ADD CONSTRAINT ... FOREIGN KEY ... NOT VALID` then `VALIDATE` | `ShareRowExclusiveLock` on child and referenced table (blocks writes) |
| `VALIDATE CONSTRAINT` alone, own transaction | `ShareUpdateExclusiveLock` only |
| plain `CREATE INDEX` on a partitioned table | `ShareLock` on the parent and every partition |
| `CREATE INDEX CONCURRENTLY` on a partitioned parent | refused |

Safe procedure for a constraint on a large table: (1) the migration adds it `NOT VALID` and nothing else (metadata-only, held until the migrate transaction commits; the migrator's `lock_timeout` bounds the wait; the file needs `-- migration-lint: allow <reason>`); (2) after the deploy, run `VALIDATE CONSTRAINT` in its own autocommit statement, for example `docker compose exec -T postgres psql -U admin -d admin -c 'ALTER TABLE events VALIDATE CONSTRAINT <name>'`; it fails and leaves the constraint `NOT VALID` if an old row violates it. For a provably tiny settings or lookup table, add and validate in the migration. An index on a large partitioned table is built out of band: `CREATE INDEX ... ON ONLY parent`, per partition `CREATE INDEX CONCURRENTLY`, then `ALTER INDEX parent_idx ATTACH PARTITION partition_idx`.

Constraints still waiting for `VALIDATE` are enforced for new rows but unchecked for old ones, and `pg_constraint.convalidated` stays false. `0145_enum_and_port_checks` left nine on small tables (`admins_cfg_sync_outbox_reload_outcome_chk`, `chat_command_invocations_response_source_chk`, `discord_webhooks_event_type_chk`, `message_templates_category_chk`, `message_templates_locale_chk`, `server_settings_{game,query,beacon,rcon}_port_chk`); validating is optional hygiene:

```sql
SELECT conrelid::regclass AS table_name, conname FROM pg_constraint
 WHERE contype = 'c' AND NOT convalidated ORDER BY 1, 2;
-- fix or delete violating rows first, then one statement per call (autocommit):
ALTER TABLE message_templates VALIDATE CONSTRAINT message_templates_category_chk;
```

Deliberately unconstrained: `external_bans.steam_id64` (text; ban-sync adapters store whatever a feed holds, so a CHECK would fail the whole sync transaction on one malformed id), `moderation_actions.action_type` (no shared enum), and an identity CHECK on `players` (existing tests and tools insert players with neither id).

Unindexed foreign keys (57 at the last count) cost a child-table scan only on a parent delete or key update. The panel soft-deletes servers and never deletes players outside tests, so none was indexed, including the parent-delete cascades `diagnostic_events.server_id`, `chat_command_invocations.player_id` and `player_coplay.server_id`. Revisit the day a hard delete is added, building indexes per partition out of band.

### Concurrent runs

`migrate()` takes no lock and the journal table has no unique constraint on `hash`, so two migrators started together (a manual `docker compose run --rm migrator` during a deploy) race and fail non-deterministically (`pg_extension_name_index` duplicate key, `relation already exists`, `deadlock detected`). `migrate.ts` therefore wraps the run, application-role provisioning included, in `pg_advisory_lock(0x5351_4d49_4752_4154)` on a dedicated connection (`withMigrationLock`, test `packages/db/test/migration-lock.test.ts`). A second migrator logs `another migrator is running; waiting for it to finish`, waits without a timeout (`MIGRATE_LOCK_TIMEOUT_MS` does not apply) and then finds nothing pending; Postgres releases the lock if the holder dies.

### Lock timeout

`statement_timeout` and `idle_in_transaction_session_timeout` are off, but `lock_timeout` is `MIGRATE_LOCK_TIMEOUT_MS` (default `30000`, `0` disables). A DDL statement that cannot get its lock in time fails with `55P03`, the migrator exits non-zero and the deploy aborts before any app container is replaced; re-run once the blocking transaction is gone. `infrastructure/operations/deploy-stand.sh` passes `MIGRATE_LOCK_TIMEOUT_MS` (default `10000`). A value that is not a non-negative integer stops the migrator before it connects.

### TypeScript schema versus the database

Two intentional differences that no migration should "fix": `audit_log.id` is `bigserial` in `src/schema/audit-log.ts` but has no default since `0135` (the append trigger assigns it after taking the chain lock; a plain `bigint` would force every insert to pass one and the next `drizzle-kit generate` would emit DDL); `player_stat_periods` has no primary key, its identity being the `NULLS NOT DISTINCT` unique constraint `player_stat_periods_identity` on `(player_id, server_id, period_type, period_start)` because `server_id` is NULL for the cross-server rollup.

### Least-privilege database role

`PANEL_DB_USER` and `PANEL_DB_PASSWORD` are required: both compose files refuse to render without them, so no service connects as `admin`, a superuser that can run `ALTER TABLE audit_log DISABLE TRIGGER ...` and rewrite the append-only `audit_log` and `config_versions`, except the two that run DDL. `panel_app` (provisioned by the migrator; see [deployment.md](./deployment.md#database-roles) and [environment-variables.md](./environment-variables.md)) cannot. `createDatabaseClient` (api and the rcon, log-ingest, discord, config-sync and automation workers) reads catalogs once at start and logs one warning per process when its role is a superuser or owns `audit_log` or `config_versions`; it never fails a start and is silent for `panel_app`. Workers on `@squad/worker-kit` do not run the check, and `worker-event-partition` and the migrator connect as the owner by design. `infrastructure/operations/bootstrap.sh` and `infrastructure/operations/deploy-stand.sh` add `panel_app` and a generated password to `.env` / `.env.stand` when they are missing, and the stand deploy runs the migrator (after a dump) before it recreates the services whenever the login changed. On an install without them, add both (16+ character `PANEL_DB_PASSWORD`, `openssl rand -hex 32`) and run `docker compose run --rm migrator` once before the services restart. See the role in use: `docker compose exec -T postgres psql -U admin -d admin -c "SELECT usename, application_name, count(*) FROM pg_stat_activity GROUP BY 1, 2"`.

## Rollback notes for specific migrations

Applied files may not be edited.

**`0141_servers_deleted_not_live`** adds `servers_deleted_not_live_chk`: `CHECK (deleted_at IS NULL OR status NOT IN ('starting', 'running', 'stopping', 'installing'))`. The current API sets `status = 'stopped'` in the same transaction that soft-deletes a server; the release before that change does not, so deleting a live server fails with `23514`. When rolling back to such a release (`rollback-stand.sh`, or `deploy.yml -f sha=<old sha>`), drop the constraint first and re-add it after rolling forward (via `docker compose exec -T postgres psql -U admin -d admin`; the migration is recorded as applied, so redeploying does not recreate it):

```sql
-- before rolling back
ALTER TABLE servers DROP CONSTRAINT servers_deleted_not_live_chk;
-- after rolling forward
UPDATE servers SET status = 'stopped'
 WHERE deleted_at IS NOT NULL AND status IN ('starting', 'running', 'stopping', 'installing');
ALTER TABLE servers ADD CONSTRAINT servers_deleted_not_live_chk
  CHECK (deleted_at IS NULL OR status NOT IN ('starting', 'running', 'stopping', 'installing')) NOT VALID;
ALTER TABLE servers VALIDATE CONSTRAINT servers_deleted_not_live_chk;
```

**`0117_monthly_partition_defaults`** runs `LOCK TABLE <table>_default IN ACCESS EXCLUSIVE MODE` for each missing month (current UTC month and three ahead) of `chat_messages`, `bonus_transactions` and `combat_events`, held until the whole migrator transaction commits. A current database skips every month and takes no lock; one missing months (for example restored from an older dump) blocks chat inserts, bonus accruals, VIP grants and unpruned reads until commit. Apply it in a quiet window, stopping api and workers when the default partitions are large; `lock_timeout` turns a long wait into a failed deploy.

**`0160_explicit_role_permissions`** (#205) adds `roles.explicit_permissions` (default `false`) and turns the seeded `Intern` (only while it is still in its 0015 state: no panel access, no explicit rows) into an explicit-mode trainee with `panel_access`. The previous release ignores the column and derives every role from its flags, so it runs against the migrated schema, but under it an `Intern` holder gets the whole derived key set again (server start/stop/restart, whitelist and settings edits, marks). Before rolling back past 0160, move players off `Intern` or switch its `panel_access` off; the column can stay.

**`0158_retire_removed_feature_columns` / `0159_drop_removed_features`** (#206) remove the vote journal, map auto-selection, ban appeals, panel-managed rotation, the media publisher, the issue tracker and seeding notifications and rewards in two releases: 0158 only takes the retired columns out of the Drizzle schema, 0159 drops the tables and columns, deletes their rows (seed-call alert rules, `seed_needed` Discord rows, layer scheduled tasks, `issue` media links and `issue:view` grants) and folds `earn_seed` ledger rows into `earn_online` without changing balances. Rolling back to the release after 0158 works; a release before 0158 still reads the dropped tables and columns and fails against a database that applied 0159. The dropped data is not recoverable except from a `pg_dump` taken before the deploy. The stand applied a first text of 0159 that added `bonus_transactions_type_chk` validated in one step; the file was then changed to `NOT VALID` + `VALIDATE` to satisfy the migration lint. The resulting schema is the same, and drizzle does not re-run an applied migration.

**`0163_role_expiry_settings`** (#252, release 1 of 2) creates `role_expiry_settings` and copies `economy_settings.vip_expiry_windows_days` / `vip_expiry_warn_in_game` into it (defaults when that row is missing). It also takes `players.bonus_balance`, `roles.can_manage_economy` and `player_stat_periods.bonus_points` (with `players_bonus_balance_desc_idx`, `players_bonus_balance_nonneg_chk`, `player_stat_periods_bonus_idx`, `player_stat_periods_economy_chk`) out of the Drizzle schema without DDL. The economy tables stay. Rolling back to the previous release works: its tables and columns are all there, though reminder settings saved after the deploy live only in `role_expiry_settings`. 0164 drops the retired schema.

**`0164_drop_economy`** (#254, release 2 of 2 after #252 and #253) drops `bonus_transactions` (every partition), `player_bonus_accruals`, `vip_subscriptions`, `vip_tiers`, `economy_settings`, the columns `players.bonus_balance`, `roles.can_manage_economy`, `player_stat_periods.bonus_points` with the indexes and checks of 0163's list, deletes the `broadcast` rows of `scheduled_tasks` (their `scheduled_task_runs` go by cascade) and narrows `scheduled_tasks_task_type_check` to `restart`. `player_stat_periods_economy_chk` also guarded `boost_seconds >= 0`; that half comes back as `player_stat_periods_boost_seconds_chk`, validated in the migration (every row already satisfies it; the scan takes `player_stat_periods`' lock until commit). `scheduled_tasks.rotation_index` only leaves the Drizzle schema here, because the release after 0163 still names it in its `scheduled_tasks` SELECTs; the next migration drops it. Rolling back to the release after 0163 needs no step. A release before 0163 fails against a database that applied 0164. The dropped data is recoverable only from the `pg_dump` taken before the deploy.

**`0165_drop_rotation_index`** (#254) drops `scheduled_tasks.rotation_index`, which 0164 kept for the release after 0163. The release after 0164 no longer names the column, so rolling back to it needs no step; a rollback to the release after 0163 would need the column back (`ALTER TABLE scheduled_tasks ADD COLUMN IF NOT EXISTS rotation_index integer NOT NULL DEFAULT 0`).

**`0166_rename_clan_priority_roles`** (#258) renames every role whose name, case-folded and trimmed of the characters JavaScript `trim()` strips (ASCII whitespace, U+00A0, U+1680, U+2000-U+200A, U+2028, U+2029, U+202F, U+205F, U+3000, U+FEFF; PostgreSQL's `\s` misses several of them), is `clanpriority` to `ClanPriority (role)` (`ClanPriority (role N)` when taken), because that name is reserved for the synthetic clan-priority group of `Admins.cfg` and the role routes now reject it. When it renamed any, it queues one `admins_cfg_sync_outbox` row (reason `role.reserved_name_renamed`) per live container server, so the file gets the renamed group without waiting for a role event; each rename is a NOTICE in the migrator output and no `audit_log` row is written. Roles are referenced by id and names stay unique, so rolling back needs no step (the previous release still accepts a new role with the reserved name; the sync then logs the warning above and leaves it out of the file).

**`0167_matches_one_open_per_server`** (#186) widens `matches_end_reason_enum` with `log_lost`, closes every open `matches` row that has a successor (end = the first `match.ended` / `server.crashed` / `server.stopped` event between the two starts, else the successor's start as `server_restarted`; the newest round of a server is left open) and builds the partial unique index `matches_one_open_per_server_key (server_id) WHERE ended_at IS NULL`. Re-running the file changes nothing. The previous release runs against it: it closes older open rounds before opening one, so its normal path never violates the index; the one edge that does (a replayed older `open` next to the live round) raises 23505, which `worker-log-ingest` logs as `match assembly failed` without crashing (that replayed round is lost). It never writes `log_lost`. The combat events a closed ghost captured are detached out of band, see step B of [log-ingest-data-repair.md](./log-ingest-data-repair.md). To roll back past it, `DROP INDEX matches_one_open_per_server_key`; the wider CHECK can stay.

**`0168_server_queue_daily`** (#273) creates `server_queue_daily` (one row per server and UTC day: samples, sum and peak of the public queue). The previous release ignores the table and writes a flat `avg_queue = 0`, so rolling back needs no step; rows written meanwhile stay unused. Re-running the file changes nothing.

**`0169_layers_raw_ids`** (#260) deletes every row of `layers` (the 24 seed rows of 0042, whose display names are not Squad layer ids, and any row added by hand) and inserts the 209 playable layers of Squad 10.6 with `name` = the raw layer id ([layer catalog](../components/api/layers.md)). Nothing references `layers` and the columns are unchanged, so rolling back to the release before it needs no step; that release then finds ids where it expected display names. A row added by hand is not restored by a rollback: re-add it under its id.

**`0170_vehicle_catalog_client_vehicles`** (#289) inserts 180 `vehicle_catalog` rows for the vehicles of Squad client build 26005399 that the 23 seeded rows lack. It is generated by `scripts/client-assets/vehicle_blueprints.py` (never edit it by hand; `scripts/vehicle-blueprints.test.ts` fails on a difference) and is `INSERT ... ON CONFLICT (asset_id) DO NOTHING`, so a row an operator edited is kept and a second run changes nothing. It only adds rows, so the previous release ignores them. Rollback: `DELETE FROM vehicle_catalog WHERE asset_id IN (<ids of the file>)`, rows an operator edited excepted.

**`0171_clan_trigger_row_lock`** (#217) rewrites the bodies of `clan_members_enforce_priority_limit` and `clan_members_enforce_single_leader` so each locks the clan row (`FOR NO KEY UPDATE`) before counting; two concurrent roster changes in one clan no longer both pass the priority-slot and single-leader checks. Only function bodies change, so rolling back needs no step.

**`0175_retire_clan_tag_protection`** (T01.4) takes `clans.is_tag_protected` and the `clan_guard_settings` table out of the Drizzle schema and contains no DDL (`SELECT 1;`). The previous release still selects the column and reads the table, so they stay in the database until T05 drops them. Rolling back needs no step.

**`0176_retire_role_expiry_reminders`** (T02.4) takes the `role_expiry_settings` and `expiry_notifications` tables out of the Drizzle schema and contains no DDL (`SELECT 1;`). The previous release still reads and writes them, so they stay in the database until T05 drops them. Rolling back needs no step.

**`0177_retire_reports_and_chat_commands`** (T03.9) takes the `player_reports`, `report_evidence`, `reporter_stats` and `chat_command_invocations` tables and the `moderation_actions.report_id`, `server_settings.chat_commands_enabled`, `server_settings.rules_text` and `roles.can_handle_reports` columns out of the Drizzle schema and contains no DDL (`SELECT 1;`). The previous release still names them, so they stay in the database until T05 drops them after a dump. Rolling back needs no step.

**`0178_server_deleting_at`** (T06.1) adds the nullable `servers.deleting_at` column, the claim `softDeleteServer` takes (a conditional `UPDATE`, valid for 10 minutes) so a server delete no longer holds a transaction open across bridge calls. It only adds a column with no default, so the previous release keeps working. Rolling back needs no step.

**`0179_combat_events_victim_kit`** adds the nullable `combat_events.victim_kit` column (`ADD COLUMN IF NOT EXISTS`, on the partitioned parent, so every partition gets it). log-ingest writes the kit of the victim there and now fills `attacker_kit` too; the previous release neither reads nor writes `victim_kit`, so a rollback runs against the new schema unchanged.

**`0180_container_log_cursors`** (T07.3) creates the `container_log_cursors` table (`server_id` primary key, `ON DELETE CASCADE` with `servers`; `last_line_at`, `container_id`, `updated_at`), the resume point of the container log tail in worker-log-ingest. A new table only the new worker reads, so the previous release runs against the migrated database unchanged and a rollback just ignores it.

**`0181_empty_expiry_notifications`** (T05.0) runs `DELETE FROM expiry_notifications;`. The table is retired (0176) and its foreign key to `alert_events` is `ON DELETE NO ACTION`, so a leftover row would block the journal prune of that alert event once worker-event-partition stops filtering on it, which this release does. T05.1 drops the table in a later release. The previous release only filters the prune on the table, so a rollback runs against the emptied table unchanged.

**`0182_drop_retired_feature_schema`** (T05.1, push 2 of 0175-0177) drops the `clan_guard_settings`, `role_expiry_settings`, `expiry_notifications`, `chat_command_invocations`, `player_reports`, `report_evidence` and `reporter_stats` tables and the `clans.is_tag_protected`, `moderation_actions.report_id` (with `moderation_actions_report_idx`), `server_settings.chat_commands_enabled`, `server_settings.rules_text` and `roles.can_handle_reports` columns, deletes the `player_report` rows of `discord_webhooks` and `discord_message_templates`, and narrows both Discord `event_type` CHECKs to the remaining types. The previous release reads none of them. A rollback past 0182 cannot get the data back from the migration: recreate the tables from the 0180 schema and restore them from the stand dump taken before the merge (command in `docs/development/remediation/progress.md`, 2026-10-29).

**`0183`** (T05.2) deletes the `alert_events` of the VIP-expiry system rule type, then the rules of that type (the one rule 0092 seeded), and narrows `alert_rules_type_chk` to `server_crashed`, `unusual_activity`, `admin_login_new_ip` and `custom`. The previous release never writes the type: it only keeps a 409 guard on the seeded id and a read filter on the type, both harmless without the row, so a rollback runs against the new schema unchanged. A rollback does not bring the rule or its events back; nothing reads them.

## Schema scheduled for removal

`processed_events` (table and `processed_events_processed_at_idx`): nothing writes or prunes it any more; it stays because the previous release still reads and prunes it. Drop it in the release after next.

## Applying migrations manually

```bash
docker compose run --rm migrator                                           # inside compose
DATABASE_URL=postgres://admin:$PASS@127.0.0.1:5432/admin pnpm db:migrate   # from the host (Postgres on 127.0.0.1:5432)
```

## Full DB reset (dev / staging only)

Destroys all data.

```bash
docker compose stop api web caddy worker-rcon worker-log-ingest \
                    worker-event-partition worker-audit-archiver worker-metrics-sampler
docker compose exec -T postgres psql -U admin postgres -c 'DROP DATABASE IF EXISTS admin; CREATE DATABASE admin;'
docker compose exec -T redis sh -c 'REDISCLI_AUTH=$(cat /run/secrets/redis_password) redis-cli FLUSHALL'
docker compose run --rm migrator
docker compose up -d
```

The host file `/var/lib/squad-panel/.first-owner-claimed` is informational only: `panel_meta.first_owner_claimed` decides whether the first-owner claim fires, so a stale sentinel does not wedge it, and the next successful Steam login overwrites it. Removing it first is optional (`sudo rm -f /var/lib/squad-panel/.first-owner-claimed`).

## Audit chain integrity

Verify the hash chain after any restore or migration (`scripts/verify-audit-chain.ts`; exits non-zero on the first broken link with the offending row `id`):

```bash
DATABASE_URL=postgres://admin:$PASS@127.0.0.1:5432/admin pnpm verify:audit-chain
```

The chain alone cannot show that rows were cut off its tail or that it was regenerated wholesale. Anchor its head outside the database:

```bash
AUDIT_CHAIN_PRINT_HEAD=1 pnpm verify:audit-chain         # record the printed `head: <id>:<row_hash>` off the database host
AUDIT_CHAIN_ANCHOR=<id>:<row_hash> pnpm verify:audit-chain   # later runs and restores check the anchored row is unchanged
```

`GET /api/v1/audit/verify-chain` returns the same `head` and accepts `anchor_id` plus `anchor_hash`; a missing or changed anchored row is reported as `reason: "anchor"`. Refresh the anchor after each verified run (for example weekly).

See also [components/db](../components/db/README.md) and [deployment.md](./deployment.md) (how the migrator runs).
