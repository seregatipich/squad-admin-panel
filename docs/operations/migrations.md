# Migrations

Drizzle ORM manages the schema via forward-only SQL migrations. The migration runner is `packages/db/src/migrate.ts`; it is executed automatically by the `migrator` compose service before `api` starts.

## Key files

| Path | Purpose |
|---|---|
| `packages/db/drizzle/` | SQL migration files (`NNNN_slug.sql`). |
| `packages/db/drizzle/meta/_journal.json` | Drizzle journal — records applied migration order. Written by `pnpm db:generate`; edit by hand only to resolve a merge collision (see "Writing a migration"). |
| `packages/db/drizzle/meta/<idx>_snapshot.json` | Schema snapshot `drizzle-kit generate` diffs the TypeScript schema against. The latest one, named after the last journal `idx`, must match `src/schema/` (`test/schema-snapshot.test.ts`). |
| `packages/db/src/generate-migration.ts` | `pnpm db:generate`: runs `drizzle-kit generate` and renames the file to the next free number. |
| `packages/db/src/migrate.ts` | Thin runner: connects via `DATABASE_URL`, takes the migrator advisory lock (see "Concurrent runs"), calls `drizzle-orm/postgres-js/migrator`, exits. |
| `packages/db/src/migration-lock.ts` | The advisory lock that makes concurrent migrator runs wait for each other. |
| `packages/db/src/schema/` | TypeScript schema files consumed by Drizzle `generate`. |

## Forward-only policy

All migrations are **forward-only**. There is no `down` migration path.

- **Pre-launch**: destructive DDL (DROP TABLE, ALTER COLUMN DROP NOT NULL) is acceptable because no production data exists.
- **Post-launch**: every migration must preserve existing data. Add columns with defaults, create new tables, never drop columns in use by running code.
- **Two-phase removal.** `scripts/rollback-stand.sh` and redeploying an older SHA never undo migrations, so every migration must work with the release before it. Dropping a column or table takes two releases: the first stops reading and writing it (removes it from the Drizzle schema, which otherwise names every column in `SELECT`s), the next one drops it. Keep data you may still need: archive a table before dropping it.
- **Known exception: 0115.** `0115_remove_bss_integration` dropped `players.role_lifecycle_event_id`, `panel_meta.vip_lifecycle_strict` and `vip_lifecycle_events` in the same release that removed them from the schema (commit `10134844`). No release before `10134844` can run against a database that applied 0115, and the `vip_lifecycle_events` history survives only in the `pg_dump` taken before it (issue #50; see "bss.games integration removed" in [deployment.md](./deployment.md)).

If a migration shipped to production must be reverted, the path is:
1. Write a new migration that undoes the structural change at the SQL level.
2. Deploy the new migration alongside reverted application code.

## Finding what a migration does

Migrations are applied in **journal order** (`meta/_journal.json`, by `when`), which is not always the order of the file numbers (`0049_clan_priority_expiry` is journal entry 53, after `0054_report_evidence`). Each file opens with a comment that names the ticket and says what it changes and why it is safe for the previous release; that comment is the description, so there is no separate table to keep current. `git log --follow -- packages/db/drizzle/<file>` shows when and why it landed. `test/schema-snapshot.test.ts` keeps the latest Drizzle snapshot equal to the TypeScript schema.

## Adding a migration

Migrations are generated with `pnpm db:generate` and then completed by hand where Drizzle falls short (triggers, partitioning, data fixes, `IF NOT EXISTS` guards).

1. Edit the relevant schema TS file under `packages/db/src/schema/` so the Drizzle schema matches the database after the migration.
2. Run `pnpm db:generate <slug>` (lowercase letters, digits, `_`). It builds `@squad/db`, diffs the schema against the latest snapshot, writes `drizzle/NNNN_<slug>.sql` with the next free file number, appends the journal entry (next `idx`, `"version": "7"`, a `when` later than the previous entry's, `"breakpoints": true`) and writes the new `meta/<idx>_snapshot.json`. No database is needed. It prints `No schema changes` and writes nothing when the schema equals the snapshot.
   - For SQL the schema cannot express (a trigger, a data backfill, a partition), run `pnpm db:generate <slug> --custom`: it creates an empty `NNNN_<slug>.sql` and carries the snapshot over unchanged. Change the schema TS first if the migration also changes what Drizzle models, and run the plain form.
3. Open the file and finish it: an opening ticket comment, statements separated by `--> statement-breakpoint`, idempotent (`IF NOT EXISTS`, `DROP … IF EXISTS` before `ADD`), plus any hand-written DDL. Never edit the snapshot or the journal to make a hand-written change "fit".
4. Apply locally: `DATABASE_URL=postgres://admin:$PASS@127.0.0.1:5432/admin pnpm db:migrate`, and cover the change with a test under `packages/db/test/`.
5. Stage the schema change, the migration file, the journal and the snapshot in the same commit.

Drizzle names a file after its journal position, which fell behind the file numbers long ago (see "Finding what a migration does"), so `db:generate` renames the file it produced to the next free file number; the snapshot keeps drizzle-kit's name (`meta/<journal idx>_snapshot.json`) because it is addressed by journal position. Snapshots older than 0126 do not exist: `0126_snapshot.json` is the baseline taken from the TypeScript schema (which `test/schema-ddl-parity.test.ts` keeps equal to the migrated database for indexes and CHECKs).

Never renumber or edit an applied migration file — not even a comment.

### Writing a migration

`bash scripts/test-migration-lint.sh` (run in CI) enforces the first three rules and the journal check below:

- **No `BEGIN;` / `COMMIT;`.** `drizzle-orm`'s `migrate()` runs every pending migration in one transaction. An explicit `COMMIT` ends it early, and every later migration then runs in autocommit, so a failure half-way leaves a partially applied schema and no journal row. Migrations 0008–0020 predate this rule and are grandfathered.
- **CHECK constraints on large partitioned tables are added `NOT VALID`** (`events`, `chat_messages`, `combat_events`, `diagnostic_events`, `bonus_transactions`, `player_sessions`): a plain `ADD CONSTRAINT … CHECK` additionally scans every partition under its lock. For migrations numbered 0143 and later the lint goes further and flags **any** `ADD CONSTRAINT … CHECK` / `FOREIGN KEY` (and `ADD COLUMN … REFERENCES`) on `events`, `chat_messages`, `combat_events`, `player_sessions`, `audit_log`, `bonus_transactions`, `diagnostic_events` and `player_*history`, `NOT VALID` or not, unless the file carries `-- migration-lint: allow <reason>`. `NOT VALID` followed by `VALIDATE` in the same migration does not avoid the long lock; see "`NOT VALID` does not avoid the lock" below.
- **No index builds or row rewrites on large tables in a migration** (`events`, `diagnostic_events`, `combat_events`, `chat_messages`, `audit_log`, `players`; index builds also on `player_sessions`, `bonus_transactions` and `player_*history`), enforced for migrations numbered 0139 and later (earlier files are the grandfathered baseline). See "Large tables" below.
- **Indexes on large partitioned tables** are built per partition: `CREATE INDEX … ON ONLY parent`, one index per partition, then `ALTER INDEX … ATTACH PARTITION`.
- **The journal and the files agree** (checked for every migration, no grandfathering). Merging two branches that each added a migration collides on the tail of `meta/_journal.json`; keep both sides, give the later migration the next free number, and make its `when` later than the previous entry's. Both branches also created a `meta/<idx>_snapshot.json` for the same `idx`: on the branch that merges second, drop its migration, journal entry and snapshot, merge, and run `pnpm db:generate` again so the snapshot chain includes both schema changes. The lint fails on a file with no journal entry, an entry with no file, two files sharing a number, a repeated `tag` or `idx`, and a `when` that is not later than the previous entry's — the last is silent in production, because `drizzle-orm` skips an entry older than the latest one already applied.
- **Stay compatible with the previous release**, which keeps running against the new schema after a rollback: add first, drop what it still reads only in a later release.

### Large tables

`drizzle-orm`'s `migrate()` applies every pending migration in **one transaction**. On `events`, `diagnostic_events`, `combat_events`, `chat_messages`, `audit_log` and `players` that has two consequences:

- A plain `CREATE INDEX` (with or without `IF NOT EXISTS`) takes a SHARE lock for the whole build, which blocks every insert and update on the table while the stand's api and workers keep running; `CREATE INDEX CONCURRENTLY` is rejected inside a transaction, so it is not an option here.
- An unbounded `UPDATE`/`DELETE` backfill (0138 is the one-statement example) holds its row locks and writes all its WAL until the transaction commits, and everything queued behind a lock it needs waits too.

So `scripts/test-migration-lint.sh` fails a new migration that contains `CREATE [UNIQUE] INDEX … ON <large table>` or an `UPDATE`/`DELETE` of one without a `LIMIT`. What to do instead:

- **Index:** ship it as a batched out-of-band job (build each partition's index separately, `CREATE INDEX CONCURRENTLY` on the partition, then attach), or run it in a maintenance window with `SET lock_timeout`, and keep the migration for the schema change only. `ON ONLY` parent indexes, indexes on a table created in the same file and indexes on other tables are not flagged.
- **Backfill:** do it in batches (`WHERE id IN (SELECT id … LIMIT n)` in a loop outside the migration, e.g. from a worker tick or a one-off script), idempotent and resumable. A single statement with a `LIMIT` is treated as one batch and is not flagged.
- **A migration that really needs it** (the table is provably empty or small on every deployment, or it runs in a planned window) opts out with a line anywhere in the file: `-- migration-lint: allow <reason>`. The reason is mandatory and is reviewed like any other part of the diff.

Migrations 0144, 0146 and 0147 add indexes to the partitioned `combat_events` and `chat_messages` and take the middle path: the index is declared `ON ONLY` the parent (metadata only), and a `DO` block loops over `pg_inherits`, builds each existing partition's index and `ATTACH`es it (the parent index turns valid when the last one is attached). Partitions attached later by `worker-event-partition` get the index from `ATTACH PARTITION` itself. The lint does not flag it (the `CREATE INDEX` is dynamic SQL), but it is not free: each partition build holds a SHARE lock on that partition until the migration commits, so on a large partition, ingest into it waits for the build. Run such a migration in a quiet window, and prefer a batched out-of-band `CREATE INDEX CONCURRENTLY` per partition when a partition is big enough that a pause is unacceptable.

A migration that queues behind a long-running transaction no longer blocks the deploy indefinitely: the migrator sets a finite `lock_timeout` (see "Lock timeout").

### `NOT VALID` does not avoid the lock

An earlier version of this document (and the comment of migration 0141) claimed that `ADD CONSTRAINT … NOT VALID` plus a later `VALIDATE CONSTRAINT` avoids the long lock. That is only true when the two statements run in **different transactions**, and a migration cannot arrange that: `migrate()` runs everything pending in one. Measured on Postgres 18 with `pg_locks` inside a single transaction (`BEGIN; … ; SELECT … FROM pg_locks WHERE pid = pg_backend_pid()`, nothing committed in between):

| Statement(s) in one transaction | Locks held on the table until commit |
|---|---|
| `ADD CONSTRAINT … CHECK … NOT VALID` | `AccessExclusiveLock` (blocks reads and writes) |
| `ADD CONSTRAINT … CHECK … NOT VALID` then `VALIDATE CONSTRAINT` | `AccessExclusiveLock` (and the scan runs under it) |
| `ADD CONSTRAINT … FOREIGN KEY … NOT VALID` then `VALIDATE CONSTRAINT` | `ShareRowExclusiveLock` on the child and the referenced table (blocks writes) |
| `VALIDATE CONSTRAINT` alone, in its own transaction | `ShareUpdateExclusiveLock` only (reads and writes continue) |
| plain `CREATE INDEX` on a partitioned table | `ShareLock` on the parent **and every partition** (blocks inserts for the whole build) |
| `CREATE INDEX CONCURRENTLY` on a partitioned parent | refused: `cannot create index on partitioned table … concurrently` |

So the safe procedure for a constraint on a large table is:

1. **Migration:** add the constraint `NOT VALID` and nothing else. The `AccessExclusiveLock` (CHECK) or `ShareRowExclusiveLock` (FK) is metadata-only but is held until the migrate() transaction commits, so it is short only while the rest of the batch is short; the migrator's `lock_timeout` bounds the wait to acquire it. New rows are checked from the moment it commits. A migration that does this on one of the tables listed above needs `-- migration-lint: allow <reason>`; the reason says why the batch is short or the table small.
2. **After the deploy:** `VALIDATE CONSTRAINT` in its own transaction (autocommit `psql`, one statement per call), e.g. `docker compose exec -T postgres psql -U admin -d admin -c 'ALTER TABLE events VALIDATE CONSTRAINT <name>'`. It scans the table under `ShareUpdateExclusiveLock` and fails, leaving the constraint `NOT VALID`, if an old row violates it. Until then `pg_constraint.convalidated` is false and the planner cannot use the constraint.
3. Where the data is provably tiny (a settings or lookup table), skip the two steps and add and validate in the migration.

An **index** on a partitioned large table (`events`, `player_sessions`, `diagnostic_events`, `chat_messages`, `combat_events`, `bonus_transactions`) cannot be built `CONCURRENTLY` on the parent and a plain build blocks inserts for its whole duration. Build it out of band: `CREATE INDEX … ON ONLY parent` (metadata only), then for each partition `CREATE INDEX CONCURRENTLY … ON partition`, then `ALTER INDEX parent_idx ATTACH PARTITION partition_idx`. Accept the plain build in a migration only for a table that is tiny on every deployment, with the allow marker.

### Concurrent runs

`drizzle-orm`'s `migrate()` takes no lock and the journal table (`drizzle.__drizzle_migrations`) has no unique constraint on `hash`, so two migrators started together (a manual `docker compose run --rm migrator` overlapping a deploy) race. Measured on Postgres 18, two runs against an empty database failed non-deterministically with `duplicate key value violates unique constraint "pg_extension_name_index"`, `relation … already exists`, or `deadlock detected` (`40P01`) when one migration was pending. `packages/db/src/migrate.ts` therefore wraps the whole run (migrations and application-role provisioning) in `pg_advisory_lock(0x5351_4d49_4752_4154)` taken on a dedicated connection (`withMigrationLock`, `packages/db/src/migration-lock.ts`). A second migrator logs `another migrator is running; waiting for it to finish`, waits, and then finds nothing pending. The lock wait has no timeout (the holder may legitimately run a long migration; `MIGRATE_LOCK_TIMEOUT_MS` does not apply to it) and Postgres releases the lock if the holder dies. Regression test: `packages/db/test/migration-lock.test.ts`.

### Lock timeout

`packages/db/src/migrate.ts` keeps `statement_timeout` and `idle_in_transaction_session_timeout` off (a migration may legitimately run for minutes) but gives `lock_timeout` a finite value: `MIGRATE_LOCK_TIMEOUT_MS`, default `30000` (30 s), `0` disables it. A DDL statement that cannot get its lock in that time (typically because an api or worker transaction is holding or queued on the table) fails with `55P03`, the migrator exits non-zero and the deploy aborts before any app container is replaced; re-run the deploy when the blocking transaction is gone. `scripts/deploy-stand.sh` passes `MIGRATE_LOCK_TIMEOUT_MS` (default `10000`) to the migrator it runs. An invalid value (not a non-negative integer) stops the migrator before it connects.

### Hand-written constraint DDL

Some cross-row invariants can only be enforced by triggers, which Drizzle does not generate from the schema TS (for example the `clans` / `clan_members` tag, leader and priority-slot rules of migrations 0022 and 0125). Write that DDL straight into the migration (`pnpm db:generate <slug> --custom`), idempotent, and test it against the migrated database; there is no second copy of it anywhere else, so a test can never pass against SQL the migration does not contain.

### Constraints waiting for `VALIDATE`

A constraint a migration adds `NOT VALID` is enforced for every row written afterwards, but rows that predate it are not checked and `pg_constraint.convalidated` stays false until `VALIDATE CONSTRAINT` runs in its own transaction (see "`NOT VALID` does not avoid the lock"). `0145_enum_and_port_checks` leaves nine such constraints on small tables: `admins_cfg_sync_outbox_reload_outcome_chk`, `chat_command_invocations_response_source_chk`, `discord_webhooks_event_type_chk`, `message_templates_category_chk`, `message_templates_locale_chk` and `server_settings_{game,query,beacon,rcon}_port_chk`. Validating them is optional hygiene, not a deploy step; list what is pending and validate one at a time:

```sql
-- constraints still NOT VALID
SELECT conrelid::regclass AS table_name, conname FROM pg_constraint
 WHERE contype = 'c' AND NOT convalidated ORDER BY 1, 2;

-- rows that would fail one of them, e.g.
SELECT count(*) FROM message_templates WHERE category NOT IN ('warn','info','vip','other');

-- one statement per call (autocommit), never inside BEGIN together with other DDL
ALTER TABLE message_templates VALIDATE CONSTRAINT message_templates_category_chk;
```

A `NOT VALID` constraint still rejects an `UPDATE` of an old row that violates it, so fix or delete such a row first. Deliberately not constrained, with the reason: `external_bans.steam_id64` is `text` while `players.steam_id64` is `bigint`, but the `json_generic`, `battlemetrics_json` and `csv` ban-sync adapters store whatever string a feed holds, so a `^[0-9]{17}$` CHECK would fail the whole sync transaction on one malformed id (validate in the adapters first); `moderation_actions.action_type` is written by many routes and workers with no shared enum; `bonus_transactions.reference_type` sits on a large partitioned table; and an identity CHECK on `players` (`steam_id64` or `eos_id`) would break the existing tests and tools that insert players with neither.

### Foreign keys without a supporting index

An unindexed foreign key costs a scan of the child table only when a parent row is deleted or its key updated. The panel soft-deletes servers (`servers.deleted_at`) and never deletes a player outside tests, so no production path performs such a delete and no index was added for the 57 unindexed foreign keys. Per large table: `bonus_transactions.actor_player_id` (`SET NULL`), `diagnostic_events.server_id` (`SET NULL`), `chat_command_invocations.player_id` (`SET NULL`) and `player_coplay.server_id` (`CASCADE`) are all parent-delete cascades and stay unindexed. Revisit this the day a hard delete of a player or server is added: build the index per partition out of band first (see "`NOT VALID` does not avoid the lock").

### TypeScript schema versus the database

Two differences are intentional and must not be "fixed" by a migration:

- `audit_log.id` is declared `bigserial` in `src/schema/audit-log.ts` but the column has no default since `0135`: the append trigger assigns the id after taking the chain lock. The TypeScript type exists so inserts may omit `id`; declaring it as a plain `bigint` would make every audit insert pass one, and the next `drizzle-kit generate` would emit DDL for the difference.
- `player_stat_periods` has no primary key. Its identity is the `NULLS NOT DISTINCT` unique constraint `player_stat_periods_identity` on `(player_id, server_id, period_type, period_start)` because `server_id` is NULL for the cross-server rollup row. A primary key would force `server_id` NOT NULL and rewrite the table.

`events.server_id`'s foreign key (`events_server_id_fkey`, created by `0000_init.sql`) was missing from the TypeScript schema and is declared there since `0144`; its snapshot records it without any DDL.

### Least-privilege database role

`.env.example` ships `PANEL_DB_USER` blank, and the compose files then connect every service as `admin`, a superuser that owns every object and can run `ALTER TABLE audit_log DISABLE TRIGGER …` to rewrite the append-only `audit_log` and `config_versions`. `panel_app` (provisioned by the migrator, see [deployment.md](./deployment.md#database-roles) and [environment-variables.md](./environment-variables.md)) cannot. Since the stack falls back to `admin` silently, `createDatabaseClient` (the api and the rcon, log-ingest, discord, config-sync and automation workers) now checks its role once at start and logs one warning per process when it is a superuser or owns `audit_log` or `config_versions`:

```
database role "admin" is a superuser: it can disable the append-only triggers of audit_log and config_versions. Set PANEL_DB_USER and PANEL_DB_PASSWORD so the stack connects as the least-privilege role (docs/operations/migrations.md, "Least-privilege database role").
```

The check reads only catalogs, never fails a start and is silent for `panel_app`. Workers built on `@squad/worker-kit` open their own connection and do not run it; `worker-event-partition` and the migrator connect as the owner by design. To remove the warning on an existing install or the stand: add `PANEL_DB_USER` and a 16+ character `PANEL_DB_PASSWORD` (`openssl rand -hex 32`) to `.env` / `.env.stand`, run the migrator once (`docker compose run --rm migrator`), then restart the services. To see which role a service uses right now: `docker compose exec -T postgres psql -U admin -d admin -c "SELECT usename, application_name, count(*) FROM pg_stat_activity GROUP BY 1, 2"`.

## Rollback and lock notes for specific migrations

Rolling back never undoes a migration (see "Forward-only policy"), so a release that is older than a migration runs against the newer schema. Two migrations have a cost an operator has to plan for. Neither file may be edited: both are applied.

### `0141_servers_deleted_not_live`: rolling back before #137 breaks server delete

The migration adds `servers_deleted_not_live_chk`: `CHECK (deleted_at IS NULL OR status NOT IN ('starting', 'running', 'stopping', 'installing'))`. Since #137 the API sets `status = 'stopped'` in the same transaction that soft-deletes a server, so the constraint holds. A release **before #137** soft-deletes without touching `status`, so deleting a server that is `running` (or `starting`, `stopping`, `installing`) fails with a `23514` check violation and the server stays undeleted. Every other part of that release works.

If you must roll back to a release older than #137 (`rollback-stand.sh`, or `deploy.yml -f sha=<old sha>`), drop the constraint first and re-add it after rolling forward again:

```sql
-- before rolling back
ALTER TABLE servers DROP CONSTRAINT servers_deleted_not_live_chk;

-- after the stand runs a release with the #137 delete again
UPDATE servers
   SET status = 'stopped'
 WHERE deleted_at IS NOT NULL
   AND status IN ('starting', 'running', 'stopping', 'installing');
ALTER TABLE servers ADD CONSTRAINT servers_deleted_not_live_chk
  CHECK (deleted_at IS NULL OR status NOT IN ('starting', 'running', 'stopping', 'installing')) NOT VALID;
ALTER TABLE servers VALIDATE CONSTRAINT servers_deleted_not_live_chk;
```

The `UPDATE` repeats the migration's own backfill: servers deleted by the older release while the constraint was gone keep their live status, and `VALIDATE` fails on them otherwise. Run the statements with `docker compose exec -T postgres psql -U admin -d admin`. Do not redeploy the migration to re-create the constraint: it is already recorded as applied, so the migrator skips it.

### `0117_monthly_partition_defaults`: ACCESS EXCLUSIVE on the default partitions

For every month it has to create (the current UTC month and three ahead, per table), the migration runs `LOCK TABLE <table>_default IN ACCESS EXCLUSIVE MODE`, moves that range's rows out of the default partition and attaches the new partition. The tables are `chat_messages`, `bonus_transactions` (the bonus ledger) and `combat_events`. Like the rest of the migrator's work it runs in **one transaction**, so each lock is held until the whole run commits.

A database that is already current (its months exist, `worker-event-partition` keeps them) skips every month and takes no lock. On a database that is missing months, for example one restored from an older dump, the lock blocks every read and write that has to look at the default partition: chat inserts, bonus accruals, VIP grants and the unpruned reads of those tables wait until the migration commits, and the migration itself waits for in-flight transactions on them. Apply it in a quiet window, and stop the api and the workers when the default partitions are large. The migrator's `lock_timeout` (see "Lock timeout") turns a long wait behind a running transaction into a failed deploy instead of an unbounded stall; re-run it when the blocking transaction is gone.

## Schema scheduled for removal

- `processed_events` (table and `processed_events_processed_at_idx`): nothing writes it since #62 and, as of this release, nothing prunes it either (the `event-partition` prune is gone). It stays in the schema because the previous release still reads and prunes it, so a rollback must find it. **Drop in the release after next.**

## Applying migrations manually

```bash
# Inside compose (migrator service):
docker compose run --rm migrator

# From host (requires Postgres port 5432 exposed on 127.0.0.1):
DATABASE_URL=postgres://admin:$PASS@127.0.0.1:5432/admin pnpm db:migrate
```

## Full DB reset (dev / staging only)

**Destroys all data.** Used after destructive forward-only migrations or for a clean dev environment.

```bash
docker compose stop api web caddy worker-rcon worker-log-ingest \
                    worker-event-partition worker-audit-archiver worker-metrics-sampler
docker compose exec -T postgres psql -U admin postgres -c 'DROP DATABASE IF EXISTS admin; CREATE DATABASE admin;'
docker compose exec -T redis redis-cli FLUSHALL
docker compose run --rm migrator
docker compose up -d
# Optional cleanup (no longer required, kept for hygiene):
sudo rm -f /var/lib/squad-panel/.first-owner-claimed
```

**Sentinel file behavior (2026-04-25 onward).** The host file `/var/lib/squad-panel/.first-owner-claimed` is **informational only** — `claimFirstOwner` does not consult it when deciding whether the trick should fire. The DB (`panel_meta.first_owner_claimed`) is the single source of truth, so a stale sentinel from a previous installation no longer wedges the claim path. The next successful Steam login overwrites the sentinel with the new Owner's metadata.

Removing the sentinel before a fresh login is therefore optional but recommended for ops cleanliness. Code from before this fix DID short-circuit on the sentinel — see `docs/components/rbac/troubleshooting.md` "Wedge after reinstall" for the migration story and a manual-recovery SQL block.

## Audit chain integrity

The `audit_log` table is hash-chained. Verify the chain after any DB restore or migration:

```bash
DATABASE_URL=postgres://admin:$PASS@127.0.0.1:5432/admin pnpm verify:audit-chain
```

Script: `scripts/verify-audit-chain.ts`. Exits non-zero on the first broken link with the offending row `id`.

The chain alone cannot show that rows were cut off its tail or that it was regenerated as a whole by someone with write access to the table. Anchor its head outside the database (issue #50, #1064):

```bash
# After a verified run, record the printed `head: <id>:<row_hash>` line in an ops log
# or password-manager note, not on the database host:
AUDIT_CHAIN_PRINT_HEAD=1 pnpm verify:audit-chain
# Later runs (and every restore) check that the anchored row still exists unchanged:
AUDIT_CHAIN_ANCHOR=<id>:<row_hash> pnpm verify:audit-chain
```

`GET /api/v1/audit/verify-chain` returns the same `head` and accepts `anchor_id` + `anchor_hash`; a missing or changed anchored row is reported as `reason: "anchor"`. Refresh the recorded anchor after each verified run (for example weekly); rows appended since the anchor do not affect it.

## See also

- [`docs/components/db/README.md`](../components/db/README.md) — schema overview and table descriptions.
- [`docs/architecture/data-flow.md`](../architecture/data-flow.md) — how data flows through the system.
- [`docs/operations/deployment.md`](./deployment.md) — how the migrator service runs in compose.
