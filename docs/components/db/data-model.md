# `db` — Data Model

All tables live in the `public` schema of Postgres 18+. The Drizzle schema in [`packages/db/src/schema/`](../../../packages/db/src/schema/) is the source of truth for columns, types and indexes; the canonical DDL (triggers, partitions, partial indexes) is in [`packages/db/drizzle/`](../../../packages/db/drizzle/). This page lists only what the schema files do not show. The schema holds many more tables than are listed here (one file per table or table group); read the file for the rest.

## Table index

| Table | Source file | Purpose |
|---|---|---|
| `audit_log` | `audit-log.ts` | Append-only, hash-chained action log |
| `config_versions` | `config-versions.ts` | Append-only history of every cfg file edit |
| `config_snapshot_tokens`, `config_snapshot_state` | `config-snapshots.ts` | Push tokens (sha-256 hash only, one server each, `revoked_at` keeps the row) and the time and file set of the latest push of an external server's config snapshot ([config-snapshot-push.md](../../operations/config-snapshot-push.md)); both `ON DELETE CASCADE` with the server |
| `remote_list_tokens` | `remote-list-tokens.ts` | Read tokens of the admin/ban lists a game server pulls (sha-256 hash only, `kind` admins or bans, `revoked_at` keeps the row). `server_id` (nullable, `ON DELETE CASCADE`) binds a token to the server that pulls it: a bound `bans` token publishes only that server's bans, and its `last_fetched_at` (set only by a fetch from the server's own address) is the evidence the server pulls ([remote-lists.md](../../operations/remote-lists.md)) |
| `container_log_cursors` | `container-log-cursors.ts` | Per server (`server_id` primary key, `ON DELETE CASCADE`): `last_line_at` text, the Docker timestamp (9 fraction digits) of the last container log line worker-log-ingest handed over, a resuming tail asks the bridge for the lines since 10 minutes before it (the parser's context window, replayed without side effects); `container_id` text, the Docker id of the container the cursor belongs to (`''` when unknown; a different non-empty id means the container was recreated and the cursor is ignored, a `docker restart` keeps it); `updated_at` ([flows](../workers/log-ingest/flows.md#log-tail-per-server)) |
| `events` | `events.ts` | Monthly-partitioned Squad event feed |
| `processed_events` | `events.ts` | Legacy consumer-idempotency table (unused) |
| `diagnostic_events` | `diagnostic-events.ts` | Day-partitioned panel diagnostic feed (24 h retention) |
| `rcon_command_journal` | `rcon-command-journal.ts` | Day-partitioned, append-only journal of the RCON commands the panel sends (90 days) |
| `panel_meta` | `panel-meta.ts` | Singleton bootstrap state |
| `players` | `players.ts` | One row per SteamID64; identity anchor |
| `player_name_history`, `player_ip_history` | `player-*-history.ts` | Deduplicated name / IP observation logs |
| `player_api_tokens` | `player-api-tokens.ts` | Bearer API tokens (SHA-256 hash only) |
| `sessions` | `sessions.ts` | Browser sessions (`id` is the `__Host-sid` cookie) |
| `roles`, `role_permissions` | `roles.ts`, `role-permissions.ts` | RBAC roles |
| `servers`, `server_settings`, `server_credentials` | `servers.ts`, ... | Managed Squad servers |
| `player_weapon_stats`, `player_vehicle_stats`, `player_vehicle_kills` | `player-*.ts` | Dossier aggregates |
| `server_queue_daily` | `server-queue-daily.ts` | Per server and UTC day: `sample_count`, `queue_sum`, `queue_peak` of the `ShowServerInfo` public queue, tallied by the full RCON poll (#273); source of `server_daily_stats.avg_queue` |
| `whitelist_applications` | `whitelist-applications.ts` | Public whitelist/VIP application queue |
| `layers` | `layers.ts` | Layer catalog of the map pickers: `name` is the raw Squad layer id the game accepts, `map` / `gamemode` / `version` the readable parts ([layer catalog](../api/layers.md)) |
| `geoip_settings` | `geoip-settings.ts` | Singleton MaxMind configuration |
| `media_files`, `media_links` | `media-files.ts`, `media-links.ts` | Evidence store: stored videos/images and external links, attached to players, moderation actions, matches |
| `media_timecodes` | `media-timecodes.ts` | Timecodes on a stored video: `offset_seconds numeric(8,1) >= 0`, `note` 1..200 chars, nullable `created_by_player_id` (null for an anonymous delegated upload); `ON DELETE CASCADE` with the media file. Only `kind = 'video'` files get rows (enforced by the api) |

## `audit_log`

Immutable, hash-chained record of every state-mutating API action. `trg_audit_log_ins` (`audit_log_append()`) runs BEFORE INSERT: it takes the transaction-scoped advisory lock `hashtextextended('audit_log', 0)`, assigns `id` from the sequence (the column has no database default; the Drizzle schema still declares `bigserial` so inserts may omit it, see [migrations](../../operations/migrations.md#typescript-schema-versus-the-database)), reads the last `row_hash`, and sets `prev_hash`, `hash_version` and `row_hash`. `audit_log_deny()` raises `audit_log is append-only` on UPDATE and DELETE, and the statement trigger `trg_audit_log_no_truncate` on TRUNCATE.

- Actor: `actor_kind` is `'steam'` (with `actor_steam_id64`, optionally `actor_token_id`) or `'system'` (with `actor_system_label`); the `audit_log_actor_kind` CHECK enforces exactly one shape. The actor foreign keys are `NO ACTION`, so a referenced player or token can only be anonymised, never deleted; an actor column never changes after the row is written.
- Hash: `hash_version = 2` rows hash `'v2'` plus every column as `|<utf-8 byte length>:<value::text>` (`|-` for NULL, `created_at` in UTC with microseconds). `hash_version = 1` rows (older) hashed only `action_type|target_type|target_id|context::text|created_at::text` and are still verified that way; a v1 row after the first v2 row is a break. The exact column list is in migration `0135_audit_log_chain_v2.sql` and `apps/api/src/lib/audit-chain.ts`. The trigger pins `TimeZone = 'UTC'` so the hash does not depend on the writer's session.
- Indexes: `created_at` for range queries and `(actor_player_id, created_at)` to back the foreign key. There are deliberately no action/target indexes: every audit insert maintains indexes inside the global lock section.
- `after_snapshot` never contains `Rcon.cfg` contents.
- Verify with `pnpm verify:audit-chain` ([flows](README.md#audit-chain)).

**Audit insert last.** The advisory lock is global and held until `COMMIT`, so every other audit writer waits. A transaction that writes audit rows (`appendAuditEntry`/`appendAuditEntries` or the API's `writeAuditEntry`) must make them its last statements: updates, outbox enqueues and session deletes first, then the audit rows, then commit. `apps/api/test/audit-insert-last.regression.test.ts` scans every transaction callback and fails on a statement that can run after an audit insert. The config-sync per-server lease (`withAdminsCfgSyncLease` in `apps/workers/src/config-sync/syncer.ts`) follows the same rule: the sync step only queues `admins_cfg.*` rows and the lease appends them right before `COMMIT`. A transaction that must survive a failed audit insert puts it in a `SAVEPOINT` (`appendWorkerAuditInSavepoint` in config-sync); catching the error without one does not help because Postgres has already aborted the transaction.

## `config_versions`

Append-only history of every cfg edit: each `PUT /api/v1/servers/:id/configs/:name` inserts a row; restore inserts a new row with old content. For an external server the rows come from the game host's pushes (`author_label` «игровой хост», message «снимок с игрового хоста», `sha256` of the masked content, issue #212). `parent_version_id` points to the previous version of the same `(server_id, filename)`; `sha256` is indexed for the no-op short-circuit. CHECK `config_versions_author_presence`: `author_steam_id64` or `author_label` is set (`'system'` for generated versions). `trg_config_versions_no_upd` always raises `config_versions is append-only`; `trg_config_versions_no_del` has `WHEN (pg_trigger_depth() = 0)`, so the `ON DELETE CASCADE` from `servers` works while a direct DELETE is rejected. Write path: [api.md](api.md#config-file-writes-withconfigfilelock-appendconfigversion).

## `events`

Partitioned by `occurred_at` (`events_YYYY_MM`); primary key `(event_id, occurred_at)`. Mirrors `EventEnvelope`; written by worker-rcon and worker-log-ingest through `insertEventEnvelope`. Bootstrap creates 6 forward months and `worker-event-partition` adds new ones. The `server_id` foreign key is not enforced by Postgres on a partitioned parent. `events_kind_occurred_idx` is partial (`kind IN ('player.connected','player.disconnected','rcon.players_polled')`).

## `processed_events`

Legacy idempotency table. Nothing writes or prunes it (consumers dedup through a Redis key per group); it is kept so a rollback to the previous release still works and is scheduled for removal ([migrations.md](../../operations/migrations.md#schema-scheduled-for-removal)).

## `diagnostic_events`

Range-partitioned by `ts`, one partition per UTC day (`diagnostic_events_YYYYMMDD`), primary key `(id, ts)` (the partition key must be part of every unique constraint). Emitted through `packages/diag` by the API, workers and bridge. Unlike `audit_log` it is mutable: `worker-event-partition` drops partitions older than 24 h and keeps 25 (yesterday, today, 23 future days). Partition bounds and names are computed in UTC (`Date.toISOString()`), so Postgres must run with `TimeZone = 'UTC'`. `server_id` is `ON DELETE SET NULL` (history survives server deletion); `actor_steam_id64` has no foreign key; `severity` is CHECK-limited to `debug|info|warn|error|fatal`; `payload` is redacted before bundle export.

## `rcon_command_journal`

Added by migration `0173_rcon_command_journal.sql` (#185); `0174_rcon_journal_rollup_connection.sql` adds `connection_id` (the socket a row belongs to, also in the `rcon.disconnected` diagnostic), the `rollup` phase and its columns `poll_count`, `poll_errors`, `duration_max_ms` (the panel's own polls, one row per verb and minute; `duration_ms` is their p95, `ts` the start of the minute). Range-partitioned by `ts`, one partition per UTC day (`rcon_command_journal_YYYYMMDD`, 25 created by the migration, rotated by `worker-event-partition`), primary key `(id, ts)`. One command leaves a write-ahead `sent` row and one terminal row (`replied`, `timeout`, `socket_closed`, `client_closed`); a command declined before the wire leaves one `refused` row whose `reason` is `stale`, `expired`, `duplicate`, `invalid_request`, `not_connected`, `client_closed` (the worker) or `connect_failed`, `auth_failed`, `not_written` (the API's direct connection). `request_id` joins the rows of one command and is the `rcon_request_id` of `moderation_actions.context`. `source` says who sent it: `api:<route>`, `api:direct:<route>`, `worker:<component>`, `legacy` (a stream entry written by a release before the field existed) or `unknown`. `args_redacted` keeps the verb's target (and ban length) and replaces the free text of `AdminBroadcast`, `AdminWarn`, `AdminKick`, `AdminBan` by its length; `reply_redacted` holds at most 512 bytes, none for a `List*` / `Show*` reply (only `reply_bytes`), and `reply_verdict` is `rejected` for a known game rejection text and `unknown` otherwise. The connection's RCON password never appears in a column. A trigger refuses UPDATE and DELETE (and the application role has no such privilege); retention drops a whole partition. `server_id` has no foreign key: the journal outlives a deleted server. Reading it needs the database; no API or UI reads it yet.

## `panel_meta`

Singleton (`CHECK (id = 1)`, constraint `panel_meta_singleton`) created by migration `0009_panel_rbac.sql`. Holds `first_owner_claimed`, `roles_seeded`, `whitelist_role_id` and the whitelist-portal switches (`whitelist_applications_enabled`, default closed; `whitelist_application_default_days`, `null` = permanent grant). Update it; never insert a second row.

## Identity and access

- `players`: `steam_id64` (bigint) is the anchor for sessions, tokens, roles and audit actors. The Steam profile columns are written by `POST /api/v1/players/:playerId/steam-refresh` and by `worker-steam-refresh` (never-refreshed and seven-day-stale players, batches of at most 100); until the first complete refresh they stay NULL and the ban counters keep their defaults.
- `player_name_history`: unique per `(player_id, name_normalized)` (`normalizePlayerName` in `@squad/shared-config` collapses clan-tag and casing variants). `observation_count` counts how often the name came into use (worker-rcon on a name change, log-ingest on each connect), not polls; worker-rcon refreshes `last_seen_at` at most every 5 minutes (`PLAYER_LAST_SEEN_REFRESH_MS`).
- `player_ip_history`: upserted per `(steam_id64, ip)`. `recordIpObservation` with an explicit `observedAt` (log-ingest passes the log line time) is replay-safe: an observation not newer than the stored `last_seen_at` is ignored, and `players.last_known_ip` only moves to an IP the player was not seen to leave for a later one.
- `player_api_tokens`: the raw token is never stored, only `token_hash` (SHA-256).
- `sessions`: looked up on every authenticated request; `scope` is `panel` (default) or `self_service` (a Steam login whose role has no panel access; it reaches only the `/me` pages).
- `roles`: system roles are seeded by migrations 0009, 0015 and 0016 (Owner, Admin, Moderator, QueuePriority, Cameraman, Intern); only Owner has `is_system_role = true` and cannot be deleted. `roles_color_palette` CHECK limits `color` to the fixed palette. Deleting a role sets `players.role_id` to NULL.
- `roles.explicit_permissions` (default `false`, migration 0160): the role holds exactly its `role_permissions` rows that pass the flag gates, instead of every ungated catalogue key. `role_permissions` is written by `POST/PUT /api/v1/roles` (`panel_permissions`); a row is honoured only when the role's flags allow that key (plus `trigger:edit` and `message_template:manage`, which an explicit row grants on its own), so it can never grant more than the role editor shows. Permission keys: `packages/shared-config/src/permissions.ts`.

## Servers

- `servers`: `deleting_at` is the claim a running delete holds (set by a conditional `UPDATE`, cleared when the delete ends or fails, taken over after 10 minutes); soft-deleted rows carry `deleted_at`, `deleted_by_steam_id64` (FK `SET NULL`) and `deletion_backup_marker_id` (FK to `config_versions`, `SET NULL`). The partial unique index `servers_slug_active_key` (`WHERE deleted_at IS NULL`) lets a new server reuse a deleted slug. Live endpoints filter `deleted_at IS NULL`, archive endpoints `IS NOT NULL`. `status` is CHECK-limited (`servers_status_enum`) to `pending -> installing -> ready -> starting -> running -> stopping -> stopped | failed`; `runtime` is `'container'` or `'external'` (`servers_runtime_enum`). `admins_via_remote_list` and `bans_via_remote_list` (default `false`) are the per-server opt-ins to stop the panel writing `Admins.cfg` / `Bans.cfg` for a server that pulls the lists; they act only while a bound token was fetched recently ([remote-lists.md](../../operations/remote-lists.md#letting-the-panel-stop-writing-the-game-files-opt-in-off-by-default)).
- `server_settings` and `server_credentials`: one row per server, primary key `server_id`, removed with the server. Credentials hold the RCON password and optional license key as encrypted `bytea`; `rcon_host` is nullable so each caller falls back to its own `RCON_HOST_DEFAULT`.

## Dossier aggregates

`player_weapon_stats` (PK `(player_id, weapon)`), `player_vehicle_stats` (PK `(player_id, vehicle_asset_id)`, kills dealt from a vehicle) and `player_vehicle_kills` (PK `(player_id, victim_vehicle_asset_id, weapon)`, vehicles destroyed) back the player dossier. They are keyed on `players.id` (uuid, so EOS-only players aggregate) with `ON DELETE CASCADE`, and `damage` is nullable (the UI renders a dash when a log line carries no magnitude).

- Maintained incrementally: `worker-log-ingest` calls `applyCombatEventToDossier(tx, ...)` ([`packages/db/src/dossier/aggregate.ts`](../../../packages/db/src/dossier/aggregate.ts)) in the same transaction as each `combat_events` insert ([log-ingest flows](../workers/log-ingest/data-model.md)). `reconcileDossierAggregates(sql, { windowHours: 48 })` reports drift but no worker schedules it; it runs through the [dossier repair procedure](../../operations/dossier-repair.md) (`{ repair: true }` rebuilds from retained events, `retainedOnly: true` limits it to players whose whole history is retained).
- The vehicle columns are keyed by the catalog id when the engine class is in the blueprint table (`BP_BTR80_RUS` is stored as `BTR80`), by the class as logged otherwise; `combat_events` keeps the class. See [Vehicle ids and `vehicle_catalog`](../web/game-assets.md#vehicle-ids-and-vehicle_catalog).
- A suicide (`attacker_player_id = victim_player_id`) counts as neither kill nor teamkill, on the incremental and rebuild paths alike.
- Retention is indefinite; the aggregates survive `combat_events` partition drops.
- Read by `GET /api/v1/players/:playerId/{weapon,vehicle}-stats`.

## Queues and subscriptions

- `whitelist_applications`: anyone may apply; a Steam-signed-in applicant files a `verified` application. Two partial unique indexes allow one `pending` application per SteamID64 per verification state, so an anonymous application for someone else's SteamID never blocks the owner. Approval grants a time-bounded role; expiry is handled by `worker-role-expirer` through `players.role_expires_at`.

## `geoip_settings`

Singleton (`id = 00000000-0000-0000-0000-0000006e01ff`, `GEOIP_SETTINGS_SINGLETON_ID`) with the MaxMind configuration, managed by `GET`/`PUT /api/v1/integrations/geoip` (`integration:manage`).

- worker-log-ingest opens the GeoLite2 City database at `GEOIP_DB_PATH` once at start (`createMmdbLookup`) and stores country/city of each `player.connected` IP in `player_ip_history`; without the file the geo fields stay NULL. Compose bind-mounts `${GEOIP_DB_DIR:-/var/lib/squad-panel/geoip}` read-only at `/geoip`; place `GeoLite2-City.mmdb` there and restart the worker after replacing it.
- Scheduled download is not wired: `refreshGeoLite2Db` and `shouldRefreshGeoIpDb` are unused by any worker. `refreshGeoLite2Db` ([`packages/db/src/geoip/refresh.ts`](../../../packages/db/src/geoip/refresh.ts)) returns `skipped_no_key`, `download_failed`, `archive_too_large` (over `GEOIP_MAX_ARCHIVE_BYTES`, 200 MiB) or `ok`, and aborts after `GEOIP_DOWNLOAD_TIMEOUT_MS` (30 s).

## Migrations

Applied in order by `pnpm db:migrate`; the journal is [`packages/db/drizzle/meta/_journal.json`](../../../packages/db/drizzle/meta/_journal.json). Rules and the per-release list live in [operations/migrations.md](../../operations/migrations.md).
