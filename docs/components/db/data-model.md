# `db` — Data Model

All tables live in the `public` schema of a PostgreSQL 18+ database. The Drizzle schema source of truth is [`packages/db/src/schema/`](../../../packages/db/src/schema/); the canonical DDL is in the numbered SQL migrations under [`packages/db/drizzle/`](../../../packages/db/drizzle/).

---

## Table index

| Table | Source file | Purpose |
|---|---|---|
| [`audit_log`](#audit_log) | `audit-log.ts` | Append-only, hash-chained action log |
| [`ban_appeals`](#ban_appeals) | `ban-appeals.ts` | MOD-5 ban-appeal portal queue (Steam-verified submissions) |
| [`balancer_settings`](#balancer-tables-game-2) | `balancer-settings.ts` | GAME-2 singleton team-balancer rules/thresholds |
| [`balancer_proposals`](#balancer-tables-game-2) | `balancer-proposals.ts` | GAME-2 cache of dry-run balance snapshots from the SquadJS exporter |
| [`balancer_decisions`](#balancer-tables-game-2) | `balancer-decisions.ts` | GAME-2 append-only operator decisions on a snapshot |
| [`config_versions`](#config_versions) | `config-versions.ts` | Append-only history of every cfg file edit |
| [`diagnostic_events`](#diagnostic_events) | `diagnostic-events.ts` | Per-day-partitioned panel-internal diagnostic feed (24h retention) |
| [`events`](#events) | `events.ts` | Monthly-partitioned Squad event feed |
| [`processed_events`](#processed_events) | `events.ts` | Event-consumer idempotency tracker |
| [`panel_meta`](#panel_meta) | `panel-meta.ts` | Singleton row for panel bootstrap state |
| [`whitelist_applications`](#whitelist_applications) | `whitelist-applications.ts` | WL-3 public whitelist/VIP application queue |
| [`player_api_tokens`](#player_api_tokens) | `player-api-tokens.ts` | Bearer API tokens issued to players |
| [`player_ip_history`](#player_ip_history) | `player-ip-history.ts` | Per-player IP observation dedup log |
| [`player_name_history`](#player_name_history) | `player-name-history.ts` | Per-player display-name dedup log |
| [`player_weapon_stats`](#dossier-aggregates-dossier-2) | `player-weapon-stats.ts` | Per-player, per-weapon dossier aggregate |
| [`player_vehicle_stats`](#dossier-aggregates-dossier-2) | `player-vehicle-stats.ts` | Per-player kills/damage dealt from a vehicle |
| [`player_vehicle_kills`](#dossier-aggregates-dossier-2) | `player-vehicle-kills.ts` | Per-player vehicles destroyed, per (vehicle, weapon) |
| [`players`](#players) | `players.ts` | One row per SteamID64; universal identity anchor |
| [`role_permissions`](#role_permissions) | `role-permissions.ts` | M:N mapping of roles to permission keys |
| [`roles`](#roles) | `roles.ts` | RBAC role definitions |
| [`server_credentials`](#server_credentials) | `server-credentials.ts` | RCON password and license key (encrypted bytea) |
| [`server_settings`](#server_settings) | `server-settings.ts` | Per-server panel configuration |
| [`servers`](#servers) | `servers.ts` | One row per managed Squad server instance |
| [`sessions`](#sessions) | `sessions.ts` | Browser session tokens keyed on SteamID64 |
| [`vip_subscriptions`](#vip_subscriptions) | `vip-subscriptions.ts` | VIPSUB-5 recurring VIP subscriptions billed in ECON bonus points |

---

## `audit_log`

Immutable, hash-chained record of every state-mutating API action. The DB trigger `trg_audit_log_ins` (function `audit_log_append`) fills `prev_hash`, `row_hash` and `hash_version` on every INSERT. UPDATE, DELETE and TRUNCATE (statement trigger `trg_audit_log_no_truncate`, since migration 0135) raise `audit_log is append-only`.

Since migration 0135 (issue #50) rows are hashed with the **v2** canonical form: `'v2'` followed by every column (`id`, `created_at` rendered in UTC with microseconds, all actor columns, `action_type`, `target_*`, both snapshots, `context`, `status_code`, `duration_ms`), each as a `|<utf-8 byte length>:<::text value>` field (`|-` for NULL). Older rows keep `hash_version = 1` (`action_type|target_type|target_id|context::text|created_at::text`) and are still verified with that form; a v1 row after the first v2 row is a `hash_version` break. The verifier is `apps/api/src/lib/audit-chain.ts`.

**Columns**

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `id` | `bigserial` | NO | auto | Primary key; must be `String(id)` in JSON (BigInt) |
| `created_at` | `timestamptz` | NO | `now()` | |
| `actor_kind` | `text` | NO | — | `'steam'` or `'system'` |
| `actor_steam_id64` | `bigint` | YES | NULL | Set when `actor_kind = 'steam'`; FK → `players.steam_id64` ON DELETE SET NULL |
| `actor_token_id` | `uuid` | YES | NULL | Set for API-token-authenticated requests; FK → `player_api_tokens.id` ON DELETE SET NULL |
| `actor_system_label` | `text` | YES | NULL | Set when `actor_kind = 'system'` (e.g. `'status-reconciler'`) |
| `actor_ip` | `inet` | YES | NULL | Source IP when available |
| `action_type` | `text` | NO | — | Verb-noun string, e.g. `'server.start'`, `'config.write'` |
| `target_type` | `text` | YES | NULL | Entity class, e.g. `'server'`, `'player'` |
| `target_id` | `text` | YES | NULL | Entity ID |
| `before_snapshot` | `jsonb` | YES | NULL | State before mutation (omitted for creates) |
| `after_snapshot` | `jsonb` | YES | NULL | State after mutation (omitted for deletes); `Rcon.cfg` contents never included |
| `context` | `jsonb` | NO | `{}` | Arbitrary extra fields |
| `status_code` | `integer` | YES | NULL | HTTP status code that the API returned |
| `duration_ms` | `integer` | YES | NULL | Handler wall-clock time |
| `prev_hash` | `bytea` | YES | NULL | SHA-256 of the previous row's `row_hash`; NULL on the first row |
| `row_hash` | `bytea` | NO | — | `sha256(prev_hash ∥ canonical(row))` written by trigger (canonical form per `hash_version`) |
| `hash_version` | `smallint` | NO | `1` | Canonical form of `row_hash`: `1` before migration 0135, `2` since; set by the trigger |

**Indexes**

| Name | Columns | Notes |
|---|---|---|
| `audit_log_created_at_idx` | `created_at` | Time-range queries (the log export) |
| `audit_log_actor_player_idx` | `(actor_player_id, created_at)` | No query reads it; it backs the `actor_player_id` foreign key so a player delete does not scan the log |

`audit_log_action_idx` and `audit_log_target_idx` were dropped by migration 0152: nothing filters on either column, and every audit insert maintained them inside the global advisory-lock section. The list pages by primary key and the chain verifier walks by `id`.

**Constraints**

- `audit_log_actor_kind` CHECK: `(actor_kind = 'steam' AND actor_steam_id64 IS NOT NULL AND actor_system_label IS NULL) OR (actor_kind = 'system' AND actor_steam_id64 IS NULL AND actor_system_label IS NOT NULL)`

**Triggers**

| Trigger | Event | Function | Effect |
|---|---|---|---|
| `trg_audit_log_ins` | `BEFORE INSERT` | `audit_log_append()` | Acquires advisory xact lock `hashtextextended('audit_log', 0)`, assigns `id`, reads last `row_hash`, sets `prev_hash`, `hash_version` and `row_hash` |
| `trg_audit_log_no_upd` | `BEFORE UPDATE` | `audit_log_deny()` | Raises `audit_log is append-only` |
| `trg_audit_log_no_del` | `BEFORE DELETE` | `audit_log_deny()` | Raises `audit_log is append-only` |

**Hash canonical form** (same as `scripts/verify-audit-chain.ts`):

```
v1 (rows with hash_version = 1): sha256( prev_hash || utf8( action_type | target_type | target_id | context::text | created_at::text ) )
v2 (hash_version = 2):           sha256( prev_hash || utf8( 'v2' || field(id) || field(created_at UTC) || ... every column ) )
```

The trigger pins `TimeZone = 'UTC'` on itself (migration 0135), so the hash does not depend on the writer's session settings; verifiers read `created_at::text` under a UTC session. The trigger also assigns `id` itself, after taking the advisory lock; the column has no default. The Drizzle schema still declares it `bigserial` so inserts may omit it; that difference is intentional (see [migrations](../../operations/migrations.md#typescript-schema-versus-the-database)).

**Audit insert last.** The advisory lock is transaction-scoped and global: from the first `audit_log` insert until `COMMIT`, every other audit writer of the panel waits. A transaction that writes an audit row (through `appendAuditEntry`/`appendAuditEntries` or the API's `writeAuditEntry`) must therefore make its audit insert(s) its last statement(s) — run the updates, outbox enqueues (`enqueueAdminsCfgSyncForAllServers`) and session deletes first, then the audit rows, then commit. `apps/api/test/audit-insert-last.regression.test.ts` scans every `.transaction(async (tx) => { … })` / `sql.begin(…)` callback (plus helpers that always run inside one, such as `upsertPlayer` in `apps/workers/rcon/src/persist.ts`) and fails on a database statement that can run after an audit insert. The config-sync per-server lease (`withAdminsCfgSyncLease` in `apps/workers/config-sync/src/syncer.ts`) is covered the same way, and a second case pins its structure, because the scan cannot follow calls across functions: the sync step only queues its `admins_cfg.*` rows, and the lease appends them after the delivery work — including the seconds-long RCON reload confirmation and the outbox update in `delivery.ts` — has returned, right before `COMMIT`. A transaction that must not lose its main result over a failed audit insert puts that insert in a `SAVEPOINT` (config-sync's `appendWorkerAuditInSavepoint`): catching the error without one is ineffective, because Postgres has already aborted the whole transaction.

**Example row:**

```json
{
  "id": "1",
  "created_at": "2026-04-25T10:00:00.000Z",
  "actor_kind": "steam",
  "actor_steam_id64": "76561198012345678",
  "actor_token_id": null,
  "actor_system_label": null,
  "actor_ip": "10.0.0.5",
  "action_type": "server.start",
  "target_type": "server",
  "target_id": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  "before_snapshot": null,
  "after_snapshot": { "status": "starting" },
  "context": {},
  "status_code": 200,
  "duration_ms": 12,
  "prev_hash": "<hex>",
  "row_hash": "<hex>"
}
```

---

## `config_versions`

Append-only history of every server configuration file edit. Every PUT on `/api/v1/servers/:id/configs/:name` inserts one row. Restore creates a new row with old content — never a destructive update. UPDATE and DELETE raise `config_versions is append-only` (trigger allows FK cascade deletes from `servers` via `WHEN (pg_trigger_depth() = 0)`).

**Columns**

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | NO | `gen_random_uuid()` | Primary key |
| `server_id` | `uuid` | NO | — | FK → `servers.id` ON DELETE CASCADE |
| `filename` | `text` | NO | — | e.g. `'Server.cfg'` |
| `content` | `text` | NO | — | Full file text |
| `sha256` | `bytea` | NO | — | SHA-256 of `content` |
| `parent_version_id` | `uuid` | YES | NULL | Points to the immediately preceding version for this `(server_id, filename)` pair |
| `author_steam_id64` | `bigint` | YES | NULL | FK → `players.steam_id64` ON DELETE SET NULL; NULL for system-generated versions |
| `author_label` | `text` | YES | NULL | `'system'` when `author_steam_id64` is NULL |
| `author_ip` | `inet` | YES | NULL | |
| `message` | `text` | YES | NULL | Optional commit message from the editor |
| `created_at` | `timestamptz` | NO | `now()` | |

**Indexes**

| Name | Columns | Notes |
|---|---|---|
| `config_versions_server_file_time_idx` | `(server_id, filename, created_at)` | Paginated history per file |
| `config_versions_sha256_idx` | `sha256` | Dedup / no-op short-circuit |

**Constraints**

- `config_versions_author_presence` CHECK: `author_steam_id64 IS NOT NULL OR author_label IS NOT NULL`

**Triggers**

| Trigger | Event | Condition | Effect |
|---|---|---|---|
| `trg_config_versions_no_upd` | `BEFORE UPDATE` | always | Raises `config_versions is append-only` |
| `trg_config_versions_no_del` | `BEFORE DELETE` | `WHEN (pg_trigger_depth() = 0)` | Raises `config_versions is append-only`; depth > 0 allows FK cascade from `servers` |

**Example row:**

```json
{
  "id": "d3f1a2b3-0000-0000-0000-000000000001",
  "server_id": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  "filename": "Server.cfg",
  "content": "ServerName=My Squad Server\nMaxPlayers=80\n",
  "sha256": "<32 bytes hex>",
  "parent_version_id": null,
  "author_steam_id64": null,
  "author_label": "system",
  "author_ip": null,
  "message": "initial install — SteamCMD depot default",
  "created_at": "2026-04-25T08:00:00.000Z"
}
```

---

## `diagnostic_events`

Per-day range-partitioned table for panel-internal diagnostic events emitted by the API, workers, and host bridge through `packages/diag`. Unlike [`audit_log`](#audit_log) the table is **mutable** (no append-only trigger): `worker-event-partition` drops day-partitions older than 24h to keep the working set small. The composite primary key `(id, ts)` is required because `ts` is the partition key — Postgres mandates the partition key be part of every unique constraint.

**Partitioning**

- `PARTITION BY RANGE (ts)`.
- Partition naming: `diagnostic_events_YYYYMMDD`, one per UTC day.
- Bootstrap creates 25 partitions: yesterday + today + 23 future days. `worker-event-partition` rotates new days in and drops anything older than 24h.
- **UTC invariant**: partition bounds and names MUST be computed in UTC. The worker (`apps/workers/event-partition/src/index.ts`) uses `Date.toISOString()` (UTC) for both. Production Postgres MUST run with `TimeZone = 'UTC'` (or behave equivalently for date arithmetic). Migration `0018_diagnostic_events_utc_invariant.sql` documents this contract; any non-UTC bootstrap partitions written by the original `0017` `current_date` loop age out within 24h via the worker's drop-stale sweep.

**Columns**

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | NO | — | UUIDv7 generated by the emitter (sortable) |
| `ts` | `timestamptz` | NO | — | Partition key |
| `component` | `text` | NO | — | `'api'`, `'bridge'`, `'worker-rcon'`, `'worker-log-ingest'`, `'worker-event-partition'`, `'worker-audit-archiver'`, etc. |
| `severity` | `text` | NO | — | One of `'debug'`, `'info'`, `'warn'`, `'error'`, `'fatal'` |
| `kind` | `text` | NO | — | Verb-noun event identifier, e.g. `'rcon.connected'`, `'container.exited'` |
| `server_id` | `uuid` | YES | NULL | FK → `servers.id` ON DELETE SET NULL — soft reference so a deleted server does not cascade-delete its diagnostic history; rows become orphans but stay readable |
| `actor_steam_id64` | `bigint` | YES | NULL | Set when the event has a logged-in user as actor; **no FK** so the audit lifecycle of `players` is independent |
| `request_id` | `text` | YES | NULL | Fastify request id for correlation across components |
| `message` | `text` | NO | — | Short human-readable summary |
| `payload` | `jsonb` | NO | `'{}'::jsonb` | Structured per-event detail; redacted before bundle export |

**Indexes**

| Name | Columns | Notes |
|---|---|---|
| `diagnostic_events_pkey` | `(id, ts)` | Composite PK; partition key must be part of any unique index |
| `diagnostic_events_ts_idx` | `(ts DESC)` | Time-range scans for the bundle endpoint |

**Constraints**

- `diagnostic_events_severity_chk` CHECK: `severity IN ('debug','info','warn','error','fatal')`

**Differences from `audit_log`**

| Property | `audit_log` | `diagnostic_events` |
|---|---|---|
| Mutability | Append-only (UPDATE/DELETE blocked by trigger) | Mutable; DELETE used by partition pruner, UPDATE allowed |
| Partitioning | None (single table) | Range-partitioned by `ts`, one partition per UTC day |
| Retention | None enforced: `worker-audit-archiver` is a heartbeat-only stub, so rows are kept (90-day cold archiving is planned) | 24h, day-partitions dropped by `worker-event-partition` |
| Hash chain | Yes (`prev_hash` / `row_hash`) | No |
| Primary key | `id bigserial` | `(id uuid, ts timestamptz)` composite |

**Example row:**

```json
{
  "id": "018f1a2b-3c4d-7000-8000-000000000001",
  "ts": "2026-04-28T17:02:03.821Z",
  "component": "worker-rcon",
  "severity": "warn",
  "kind": "rcon.reauth_required",
  "server_id": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  "actor_steam_id64": null,
  "request_id": null,
  "message": "RCON reauth after socket reset",
  "payload": { "attempt": 2, "reason": "ECONNRESET" }
}
```

---

## `events`

Monthly-partitioned table for Squad event envelopes produced by `worker-rcon` and `worker-log-ingest`. The partition key is `occurred_at`. Partitions are named `events_YYYY_MM`. Bootstrap creates 6 months of forward partitions; `worker-event-partition` creates new ones monthly.

**Primary key**: `(event_id, occurred_at)` — composite because of partitioning.

**Columns**

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `event_id` | `uuid` | NO | — | UUIDv7 from `EventEnvelope` |
| `server_id` | `uuid` | YES | NULL | FK → `servers.id` ON DELETE CASCADE (referencing a partition-parent is not enforced by PG) |
| `occurred_at` | `timestamptz` | NO | — | Partition key |
| `kind` | `text` | NO | — | Discriminant from `EventEnvelope`, e.g. `'player.connected'` |
| `version` | `integer` | NO | `1` | Schema version of the event payload |
| `actor_kind` | `text` | YES | NULL | `'player'`, `'rcon'`, or NULL |
| `actor_id` | `text` | YES | NULL | SteamID64 string or RCON command label |
| `correlation_id` | `uuid` | YES | NULL | Groups related events |
| `payload` | `jsonb` | NO | — | Full discriminated-union payload from `EventEnvelope` |

**Indexes** (on parent; inherited by partitions)

| Name | Columns | Partial WHERE |
|---|---|---|
| `events_server_occurred_idx` | `(server_id, occurred_at DESC)` | — |
| `events_kind_occurred_idx` | `(kind, occurred_at DESC)` | `kind IN ('player.connected','player.disconnected','rcon.players_polled')` |

**Example row:**

```json
{
  "event_id": "018f1a2b-3c4d-7000-8000-000000000001",
  "server_id": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  "occurred_at": "2026-04-25T12:00:00.000Z",
  "kind": "player.connected",
  "version": 1,
  "actor_kind": "player",
  "actor_id": "76561198012345678",
  "correlation_id": null,
  "payload": { "steamId64": "76561198012345678", "name": "SquadPlayer" }
}
```

---

## `processed_events`

Legacy idempotency table for event consumers. Nothing writes it since #62 (consumers dedup through a Redis key per group) and nothing prunes it any more: the leftover rows stay until the table is dropped. It is kept only so the previous release can still read and prune it on a rollback; it is scheduled for removal in the release after next (see [migrations.md](../../operations/migrations.md#schema-scheduled-for-removal)). `processed_events_processed_at_idx` is the index of migration 0128.

**Columns**

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `event_id` | `uuid` | NO | — | Primary key |
| `group_name` | `text` | NO | — | Consumer group name |
| `processed_at` | `timestamptz` | NO | `now()` | |

---

## `panel_meta`

Singleton row (enforced by `CHECK (id = 1)`). Tracks bootstrap state so the first-owner claim and role seed are idempotent across process restarts.

**Columns**

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `id` | `smallint` | NO | `1` | Primary key; CHECK enforces value = 1 |
| `first_owner_claimed` | `boolean` | NO | `false` | Set to `true` after the first Steam login claims the Owner role |
| `roles_seeded` | `boolean` | NO | `false` | Set to `true` by migration `0009_panel_rbac.sql` after inserting the 5 system roles |
| `whitelist_role_id` | `uuid` | YES | `null` | WL-1: role treated as the whitelist grant (FK → `roles.id`) |
| `whitelist_applications_enabled` | `boolean` | NO | `false` | WL-3: master switch for the public application portal (default closed) |
| `whitelist_application_default_days` | `integer` | YES | `null` | WL-3: default grant term in days for approvals with no explicit `expires_at`; `null` = permanent |
| `created_at` | `timestamptz` | NO | `now()` | |

**Constraints**

- `panel_meta_singleton` CHECK: `id = 1`

**Example row:**

```json
{
  "id": 1,
  "first_owner_claimed": true,
  "roles_seeded": true,
  "created_at": "2026-04-20T09:00:00.000Z"
}
```

---

## `player_api_tokens`

Programmatic bearer tokens for automation scripts and external integrations. The raw token is never stored; only its SHA-256 `token_hash` is persisted.

**Columns**

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | NO | — | Primary key |
| `steam_id64` | `bigint` | NO | — | FK → `players.steam_id64` ON DELETE CASCADE |
| `name` | `text` | NO | — | Human label for the token |
| `token_hash` | `text` | NO | — | SHA-256 hex of the raw token |
| `scopes` | `text[]` | NO | `{}` | Permission keys granted to this token |
| `last_used_at` | `timestamptz` | YES | NULL | Updated on each successful authentication |
| `created_at` | `timestamptz` | NO | `now()` | |
| `revoked_at` | `timestamptz` | YES | NULL | Non-NULL = token is revoked |

**Indexes**

| Name | Columns |
|---|---|
| `player_api_tokens_steam_id64_idx` | `steam_id64` |
| `player_api_tokens_token_hash_key` | `token_hash` (UNIQUE; serves the Bearer-token lookup on every authenticated request) |

**Example row:**

```json
{
  "id": "b7e2f1a0-0000-0000-0000-000000000001",
  "steam_id64": "76561198012345678",
  "name": "CI deploy token",
  "token_hash": "a3f8...c2d1",
  "scopes": ["server:view", "server:start"],
  "last_used_at": "2026-04-25T09:00:00.000Z",
  "created_at": "2026-04-10T00:00:00.000Z",
  "revoked_at": null
}
```

---

## `player_ip_history`

Deduplicated log of observed `(steam_id64, ip)` pairs. When a player connects with an IP already in the table, `observation_count` and `last_seen_at` are upserted instead of inserting a new row. `recordIpObservation` called with an explicit `observedAt` (log-ingest passes the log line's time) is replay-safe: an observation that is not newer than the stored `last_seen_at` of the pair is ignored, so a replayed log line neither grows `observation_count` nor moves `last_seen_at` backwards, and `players.last_known_ip` is only pointed at an IP the player was not seen to leave for a later one.

**Columns**

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `id` | `bigserial` | NO | auto | Primary key |
| `steam_id64` | `bigint` | NO | — | FK → `players.steam_id64` ON DELETE CASCADE |
| `ip` | `inet` | NO | — | |
| `first_seen_at` | `timestamptz` | NO | `now()` | |
| `last_seen_at` | `timestamptz` | NO | `now()` | |
| `observation_count` | `integer` | NO | `1` | Incremented on upsert |

**Indexes**

| Name | Columns | Type |
|---|---|---|
| `player_ip_history_steam_ip_key` | `(steam_id64, ip)` | UNIQUE |
| `player_ip_history_ip_idx` | `ip` | plain |

---

## `player_name_history`

Deduplicated log of observed `(player_id, name_normalized)` pairs. Normalization (`normalizePlayerName` in `@squad/shared-config`) prevents clan-tag and casing variants from inflating the table: the same base nickname observed 50 times in a day collapses to a single row. `observation_count` counts how often the name came into use (worker-rcon increments it when a player's name changes, log-ingest on each connect), not how many polls saw it; `last_seen_at` of the current name is refreshed by worker-rcon at most every 5 minutes (`PLAYER_LAST_SEEN_REFRESH_MS`). The former `player_name_history_last_seen_at_idx` was dropped in migration 0143: no query read it.

**Columns**

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `id` | `bigserial` | NO | auto | Primary key |
| `player_id` | `uuid` | NO | — | FK → `players.id` ON DELETE CASCADE |
| `name` | `text` | NO | — | Display name as observed (UTF-8 preserved as-is) |
| `name_normalized` | `text` | NO | — | `normalizePlayerName(name)`: lowercase + strip leading clan tags (`[]`/`()`/`<>`) and leading non-letter chars |
| `first_seen_at` | `timestamptz` | NO | `now()` | |
| `last_seen_at` | `timestamptz` | NO | `now()` | |
| `observation_count` | `integer` | NO | `1` | Incremented on upsert |

**Indexes**

| Name | Columns | Type |
|---|---|---|
| `player_name_history_player_name_key` | `(player_id, name_normalized)` | UNIQUE |
| `player_name_history_name_normalized_idx` | `name_normalized` | plain |
| `player_name_history_name_normalized_trgm_idx` | `name_normalized gin_trgm_ops` | GIN (migration 0126) — serves `LIKE '%…%'` nickname search |

---

## `players`

One row per Steam account that has ever been seen on any managed server. The `steam_id64` bigint is the universal identity anchor for sessions, tokens, role assignments, and audit log entries.

**Columns**

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `steam_id64` | `bigint` | NO | — | Primary key |
| `canonical_name` | `text` | NO | — | Most recently observed display name |
| `canonical_name_normalized` | `text` | NO | — | `normalizePlayerName(canonical_name)`: lowercase + strip leading clan tags and non-letter chars |
| `eos_id` | `text` | YES | NULL | Epic Online Services ID; unique where non-NULL |
| `battle_eye_guid` | `text` | YES | NULL | BattleEye GUID |
| `last_known_ip` | `inet` | YES | NULL | Last observed connect IP |
| `role_id` | `uuid` | YES | NULL | FK → `roles.id` ON DELETE SET NULL; NULL = no panel access |
| `first_seen_at` | `timestamptz` | NO | `now()` | |
| `last_seen_at` | `timestamptz` | NO | `now()` | |
| `total_time_played_seconds` | `bigint` | NO | `0` | Cumulative playtime across all servers |
| `avatar_url` | `text` | YES | NULL | INT-1: `GetPlayerSummaries.avatarfull` |
| `persona_name` | `text` | YES | NULL | INT-1: `GetPlayerSummaries.personaname` |
| `profile_visibility` | `smallint` | YES | NULL | INT-1: `communityvisibilitystate` — 1 = private, 3 = public |
| `steam_account_created_at` | `timestamptz` | YES | NULL | INT-1: `timecreated`; Steam only returns it for public profiles |
| `vac_banned` | `boolean` | NO | `false` | INT-1: `GetPlayerBans.VACBanned` |
| `vac_ban_count` | `integer` | NO | `0` | INT-1: `NumberOfVACBans` |
| `game_ban_count` | `integer` | NO | `0` | INT-1: `NumberOfGameBans` |
| `days_since_last_ban` | `integer` | YES | NULL | INT-1: `DaysSinceLastBan`; NULL when the account has no ban at all (Steam reports 0 for both "never" and "today") |
| `owns_squad` | `boolean` | YES | NULL | INT-1: appid `393380` present in `GetOwnedGames`. **NULL = Steam withheld the library** (private profile), not "does not own" |
| `steam_playtime_minutes` | `integer` | YES | NULL | INT-1: `playtime_forever` for appid `393380` |
| `steam_checked_at` | `timestamptz` | YES | NULL | INT-1: last successful Steam poll; NULL = never refreshed |
| `created_at` | `timestamptz` | NO | `now()` | |
| `updated_at` | `timestamptz` | NO | `now()` | |

The INT-1 (#76) Steam columns are written on demand by
`POST /api/v1/players/:playerId/steam-refresh` and in the background by
`worker-steam-refresh`. The worker checks never-refreshed and seven-day-stale
Steam players in batches of at most 100. Until the first complete refresh, the
nullable fields remain NULL and the non-null ban counters keep their defaults.

**Indexes**

| Name | Columns | Partial WHERE |
|---|---|---|
| `players_eos_id_unique_idx` | `eos_id` | `eos_id IS NOT NULL` |
| `players_canonical_name_normalized_idx` | `canonical_name_normalized` | — |
| `players_canonical_name_normalized_trgm_idx` | GIN `canonical_name_normalized gin_trgm_ops` (migration 0126) — serves `LIKE '%…%'` nickname search | — |
| `players_last_seen_at_idx` | `last_seen_at` | — |
| `players_role_id_idx` | `role_id` | `role_id IS NOT NULL` |
| `players_steam_checked_at_idx` | `steam_checked_at NULLS FIRST` | `steam_id64 IS NOT NULL` |

**Example row:**

```json
{
  "steam_id64": "76561198012345678",
  "canonical_name": "SquadPlayer",
  "canonical_name_normalized": "squadplayer",
  "eos_id": "0002a1b2c3d4e5f60000000000000001",
  "battle_eye_guid": null,
  "last_known_ip": "203.0.113.42",
  "role_id": "f7e0a1b2-0000-0000-0000-000000000001",
  "first_seen_at": "2026-01-01T12:00:00.000Z",
  "last_seen_at": "2026-04-25T11:00:00.000Z",
  "total_time_played_seconds": 86400,
  "created_at": "2026-01-01T12:00:00.000Z",
  "updated_at": "2026-04-25T11:00:00.000Z"
}
```

---

## `role_permissions`

M:N join table mapping roles to permission key strings. **Legacy**: no API route writes it since the flag model (0015), and migration 0122 deleted every stored row (#36). `loadUserPermissions` still honours a row, but only when the role's flags allow that key (the same gates as the flag-derived set), so it can never grant more than the role editor shows.

**Columns**

| Column | Type | Nullable | Notes |
|---|---|---|---|
| `role_id` | `uuid` | NO | FK → `roles.id` ON DELETE CASCADE |
| `permission_key` | `text` | NO | e.g. `'server:start'`, `'audit:view'` |

**Primary key**: `(role_id, permission_key)`

**Permission key catalogue** (as seeded by migration `0009_panel_rbac.sql`):

`server:view`, `server:install`, `server:start`, `server:stop`, `server:force_stop`, `server:restart`, `server:delete`, `server:edit_settings`, `server:update`, `config:view`, `config:edit`, `config:rollback`, `player:view`, `player:view_ips`, `player:view_notes`, `player:edit_notes`, `player:set_flags`, `mod:kick`, `mod:warn`, `mod:ban_temp`, `mod:ban_perm`, `mod:unban`, `admin_group:view`, `admin_group:edit`, `whitelist:view`, `whitelist:edit`, `host:view`, `host:metrics`, `host:manage` (added migration `0012`), `audit:view`, `audit:export`, `events:view`, `user:view`, `user:manage_roles`, `role:view`, `role:create`, `role:edit`, `role:delete`, `backup:view`, `backup:trigger`, `backup:restore`, `api_token:create`, `api_token:revoke`, `discord:link`, `trigger:view`, `trigger:edit`, `scheduler:view`, `scheduler:edit`

---

## `roles`

RBAC role definitions. Six roles are seeded by migrations `0009`, `0015` and `0016`: Owner, Admin, Moderator, QueuePriority, Cameraman, Intern. Custom roles can be created by users with `role:create`. The Owner role is the only one with `is_system_role = true` and cannot be deleted.

**Columns**

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | NO | — | Primary key |
| `name` | `text` | NO | — | Unique across panel |
| `description` | `text` | YES | NULL | |
| `color` | `text` | NO | `'neutral'` | One of 16 palette values (see CHECK) |
| `is_system_role` | `boolean` | NO | `false` | System roles cannot be deleted via API |
| `created_at` | `timestamptz` | NO | `now()` | |

**Indexes**

| Name | Columns | Type |
|---|---|---|
| `roles_name_key` | `name` | UNIQUE |

**Constraints**

- `roles_color_palette` CHECK: `color IN ('red','rose','pink','fuchsia','purple','violet','indigo','blue','sky','cyan','teal','emerald','green','lime','amber','neutral')`

**Example row:**

```json
{
  "id": "f7e0a1b2-0000-0000-0000-000000000001",
  "name": "Owner",
  "description": "Полный доступ. Системная роль, не редактируется.",
  "color": "red",
  "is_system_role": true,
  "created_at": "2026-04-20T09:00:00.000Z"
}
```

---

## `server_credentials`

One row per server; primary key mirrors `servers.id`. Stores the RCON password and optional Squad license key as encrypted `bytea` values.

**Columns**

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `server_id` | `uuid` | NO | — | Primary key + FK → `servers.id` ON DELETE CASCADE |
| `rcon_host` | `text` | YES | NULL | NULL = callers use `RCON_HOST_DEFAULT` env var; non-NULL pins a specific hostname |
| `rcon_port` | `integer` | NO | — | |
| `rcon_password_encrypted` | `bytea` | NO | — | AES-256-GCM encrypted value |
| `license_key_encrypted` | `bytea` | YES | NULL | AES-256-GCM encrypted; NULL if no license |
| `key_version` | `integer` | NO | `1` | Encryption key rotation counter |

---

## `server_settings`

One row per server; primary key mirrors `servers.id`. Stores Docker-level and Squad-runtime parameters.

**Columns**

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `server_id` | `uuid` | NO | — | Primary key + FK → `servers.id` ON DELETE CASCADE |
| `install_path` | `text` | NO | — | Host path under `/var/lib/squad-panel/configs/{uuid}` |
| `game_port` | `integer` | NO | — | Squad game port (UDP) |
| `query_port` | `integer` | NO | — | Steam query port (UDP) |
| `beacon_port` | `integer` | NO | — | Steam beacon port (UDP) |
| `rcon_port` | `integer` | NO | — | Valve RCON port (TCP) |
| `max_players` | `integer` | NO | `100` | |
| `tickrate` | `integer` | NO | `50` | |
| `multihome` | `inet` | YES | NULL | Bind to a specific NIC |
| `extra_args` | `text` | NO | `''` | Stored only: no `container_run` call passes it (#43) |
| `launch_args_override` | `text` | YES | NULL | Completely replaces the default arg set when non-NULL |
| `cpu_affinity` | `text` | YES | NULL | `taskset` mask. Stored only, not applied (#43) |
| `cpu_weight` | `integer` | YES | NULL | cgroup `CPUWeight` (100–10000). Stored only, not applied (#43) |
| `niceness` | `integer` | YES | NULL | Process nice value (-20 to 19). Stored only, not applied (#43) |
| `memory_high_mb` | `integer` | YES | NULL | Soft memory limit in MiB, passed as `docker run --memory-reservation` when the container is created (#157) |
| `memory_max_mb` | `integer` | YES | NULL | Hard memory limit in MiB, passed as `docker run --memory` when the container is created (#157) |
| `pids_limit` | `integer` | YES | NULL | Cap on the container's processes and threads, passed as `docker run --pids-limit` (#157); NULL = unlimited. Migration 0142 |
| `io_weight` | `integer` | YES | NULL | cgroup `IOWeight` (1–10000). Stored only, not applied (#43) |

| `multihome` | `inet` | YES | NULL | Bind to a specific NIC; passed as `RCONIP=`/`MULTIHOME=` (IP literal, validated by API and bridge) |
| `extra_args` | `text` | NO | `''` | **Inert** (#53): never passed to the container; the API no longer writes it |
| `launch_args_override` | `text` | YES | NULL | **Inert** (#53) |
| `cpu_affinity` | `text` | YES | NULL | **Inert** (#53): no cgroup/cpuset is applied |
| `cpu_weight` | `integer` | YES | NULL | **Inert** (#53) |
| `niceness` | `integer` | YES | NULL | **Inert** (#53) |
| `memory_high_mb` | `integer` | YES | NULL | Soft memory limit in MiB (`--memory-reservation`); applied (#157) |
| `memory_max_mb` | `integer` | YES | NULL | Hard memory limit in MiB (`--memory`); NULL = the container runs without a memory limit (#157) |
| `pids_limit` | `integer` | YES | NULL | `--pids-limit`; NULL = unlimited (#157) |
| `io_weight` | `integer` | YES | NULL | **Inert** (#53) |
| `chat_commands_enabled` | `boolean` | NO | `true` | AUTO-4 (#75): per-server toggle for panel-owned in-game chat commands (`!stats`/`!rules`/`!report`); disable where an RNSquadJS sidecar runs its own `chatCommands` |
| `rules_text` | `text` | YES | NULL | AUTO-4 (#75): text returned in-game for `!rules` (capped to the RCON single-message limit) |

> Also present but not enumerated above: `seed_live_at`, `seed_hysteresis` (SEED-1, migration 0058).

---

## `servers`

One row per managed Squad server instance. Multi-tenancy columns (`org_id`) were removed in migrations 0009–0010.

**Columns**

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | NO | — | Primary key |
| `display_name` | `text` | NO | — | Human name shown in the UI |
| `slug` | `text` | NO | — | URL-safe unique identifier |
| `description` | `text` | YES | NULL | |
| `status` | `text` | NO | `'pending'` | See status enum below |
| `runtime` | `text` | NO | `'container'` | Only `'container'` is allowed |
| `container_id` | `text` | YES | NULL | Docker container short ID or name |
| `tags` | `text[]` | NO | `{}` | Free-form labels |
| `timezone` | `text` | NO | `'UTC'` | IANA timezone name |
| `is_canary` | `boolean` | NO | `false` | Marks canary/staging server instances |
| `deleted_at` | `timestamptz` | YES | NULL | Soft-delete marker; non-NULL row is hidden from active list endpoints |
| `deleted_by_steam_id64` | `bigint` | YES | NULL | FK → `players.steam_id64` ON DELETE SET NULL; actor that issued the deletion |
| `deletion_backup_marker_id` | `uuid` | YES | NULL | FK → `config_versions.id` ON DELETE SET NULL; first row of the deletion-time backup batch |
| `created_at` | `timestamptz` | NO | `now()` | |
| `updated_at` | `timestamptz` | NO | `now()` | |

**Status enum** (enforced by CHECK `servers_status_enum`):

`pending` → `installing` → `ready` → `starting` → `running` → `stopping` → `stopped` | `failed`

**Indexes**

| Name | Columns | Type |
|---|---|---|
| `servers_slug_active_key` | `slug` WHERE `deleted_at IS NULL` | UNIQUE (partial) |
| `servers_status_idx` | `status` | plain |
| `servers_deleted_at_idx` | `deleted_at` | plain |

**Constraints**

- `servers_status_enum` CHECK: `status IN ('pending','installing','ready','starting','running','stopping','stopped','failed')`
- `servers_runtime_enum` CHECK: `runtime IN ('container')`
- `servers_deleted_by_steam_id64_fkey` FK → `players.steam_id64` ON DELETE SET NULL
- `servers_deletion_backup_marker_id_fkey` FK → `config_versions.id` ON DELETE SET NULL

**Soft-delete semantics**

Setting `deleted_at = now()` retires a row. The partial unique index allows a freshly-installed server to reuse a slug previously held by a deleted row. List/detail endpoints filter `WHERE deleted_at IS NULL`; the archive endpoints filter `WHERE deleted_at IS NOT NULL`.

---

## `seed_subscriptions`

Per-player opt-in channels for SEED-4 “need seeders” notifications. The
composite key makes channel toggles idempotent; rows are removed with either
the player or server.

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `player_id` | `uuid` | NO | — | FK → `players.id` ON DELETE CASCADE |
| `server_id` | `uuid` | NO | — | FK → `servers.id` ON DELETE CASCADE |
| `channel` | `text` | NO | — | `email` or `webpush` |
| `created_at` | `timestamptz` | NO | `now()` | |

Primary key: (`player_id`, `server_id`, `channel`). Index:
`seed_subscriptions_server_channel_idx` on (`server_id`, `channel`).

---

## `sessions`

Browser session tokens. The `id` column is an opaque string (UUID or prefixed random value) set as the `__Host-sid` cookie. Sessions are looked up on every authenticated request.

**Columns**

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `id` | `text` | NO | — | Primary key; value stored in `__Host-sid` cookie |
| `steam_id64` | `bigint` | NO | — | FK → `players.steam_id64` ON DELETE CASCADE |
| `expires_at` | `timestamptz` | NO | — | Absolute expiry; checked on every request |
| `last_activity_at` | `timestamptz` | NO | `now()` | Sliding-window updated on activity |
| `ip` | `inet` | YES | NULL | IP at session creation |
| `user_agent` | `text` | YES | NULL | Browser User-Agent header |
| `scope` | `text` | NO | `'panel'` | VIPSUB-5 authority scope; `sessions_scope_chk` allows `panel` / `self_service`. A `self_service` session is minted for a Steam login whose role has no `panel_access` and is honoured only on routes declaring `config.selfService` |
| `created_at` | `timestamptz` | NO | `now()` | |

**Indexes**

| Name | Columns |
|---|---|
| `sessions_steam_id64_idx` | `steam_id64` |
| `sessions_expires_at_idx` | `expires_at` |

---

## `vip_subscriptions`

Recurring VIP subscriptions (VIPSUB-5, #171). Currency is internal ECON bonus points only — there is no payment provider, and integrating one is explicitly out of scope; a provider webhook remains a future seam.

`price_bonuses` and `renews_every_days` are **snapshots** taken when the subscription is created and are never re-read from `vip_tiers`: editing the catalog must not reprice a live subscription. The `role-expirer` renewal tick charges the snapshot each period and pushes `players.role_expires_at` forward; when the balance falls short the row flips to `expired` and the existing role-expiry tick removes the role once the paid period runs out. Cancelling sets `status`/`cancelled_at` only — the paid period is never clawed back.

**Columns**

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | NO | — | Primary key; app-side uuidv7 |
| `player_id` | `uuid` | NO | — | FK → `players.id` ON DELETE CASCADE |
| `tier_id` | `uuid` | NO | — | FK → `vip_tiers.id` ON DELETE RESTRICT |
| `status` | `text` | NO | `'active'` | `vip_subscriptions_status_chk`: `active` / `cancelled` / `expired` |
| `renews_every_days` | `integer` | NO | — | `vip_subscriptions_renews_every_days_chk`: `> 0` |
| `price_bonuses` | `integer` | NO | — | `vip_subscriptions_price_bonuses_chk`: `>= 0` |
| `next_renewal_at` | `timestamptz` | NO | — | Advanced by one period from the date that was due, not from the wall clock |
| `created_at` | `timestamptz` | NO | `now()` | |
| `cancelled_at` | `timestamptz` | YES | NULL | Set on cancel and on expiry |

**Indexes**

| Name | Columns | Notes |
|---|---|---|
| `vip_subscriptions_due_idx` | `status, next_renewal_at` | Renewal scan |
| `vip_subscriptions_player_idx` | `player_id` | |
| `vip_subscriptions_one_active_idx` | `player_id` WHERE `status = 'active'` | UNIQUE — one live subscription per player; a duplicate purchase answers 409 `already_subscribed` |

---

## Dossier aggregates (DOSSIER-2)

Three incremental aggregate tables back the player dossier (per-weapon / per-vehicle
stats). All are keyed on `players.id` (**uuid**, not `steam_id64`) so EOS-only
players aggregate correctly, and `damage` is **nullable** everywhere — when a source
log line carries no damage magnitude the aggregate keeps only the counters and the
UI renders "—". Migration [`0038`](#migration-history) creates them.

They are maintained by two paths in [`packages/db/src/dossier/aggregate.ts`](../../../packages/db/src/dossier/aggregate.ts):

- **Incremental** — `worker-log-ingest` calls `applyCombatEventToDossier(tx, …)` in
  the same transaction as each `combat_events` insert (see
  [log-ingest/flows.md](../workers/log-ingest/flows.md#combat--vehicle-events-dossier-2)).
- **Reconcile** — `reconcileDossierAggregates(sql, { windowHours: 48 })` (exported by `@squad/db`) can report drift against
  `combat_events`, but no worker schedules it; it runs only through the
  [dossier repair procedure](../../operations/dossier-repair.md).

**Retention is indefinite.** Unlike the source `combat_events` feed (COMBAT-2,
monthly partitions with ~12–24-month retention), these aggregates are never
partition-dropped — they are the dossier's multi-year history and survive
`combat_events` partition drops untouched.

### `player_weapon_stats`

PK `(player_id, weapon)`. Columns: `player_id uuid` (FK → `players.id` ON DELETE
CASCADE), `weapon text`, `kills int`, `teamkills int`, `damage numeric NULL`,
`shots_events int` (count of damage events), `last_used_at timestamptz`. CHECK
`kills, teamkills, shots_events >= 0`. Index `(player_id, kills DESC)`. A death
whose victim is the attacker (a suicide) counts as neither a kill nor a teamkill
here nor in `player_vehicle_stats.kills`, on the incremental path and in the
reconcile/rebuild SQL alike (`attacker_player_id IS DISTINCT FROM victim_player_id`).
Rows aggregated before that rule may still include suicides as kills; a full
`reconcileDossierAggregates(sql)` reports them and `{ repair: true }` rebuilds
from the retained events (`retainedOnly: true` limits both to the players whose
whole history is retained; see [dossier-repair.md](../../operations/dossier-repair.md)).

### `player_vehicle_stats`

Kills/damage dealt **from** a vehicle (source `attacker_vehicle`). PK
`(player_id, vehicle_asset_id)`. Columns: `player_id uuid`, `vehicle_asset_id text`,
`kills int`, `damage numeric NULL`. CHECK `kills >= 0`. Index `(player_id, kills DESC)`.

### `player_vehicle_kills`

Vehicles **destroyed**, per (vehicle, weapon). PK
`(player_id, victim_vehicle_asset_id, weapon)`. Columns: `player_id uuid`,
`victim_vehicle_asset_id text`, `weapon text`, `destroyed_count int`. CHECK
`destroyed_count >= 0`. Index `(player_id, destroyed_count DESC)`.

Read by the API dossier routes (`GET /api/v1/players/:playerId/{weapon,vehicle}-stats`,
see [api/api.md](../api/api.md#players)).

---
## `whitelist_applications`

WL-3 (#67) public whitelist/VIP application queue. Anyone may submit an application via the public portal; one signed in with Steam files a `verified` application for their own SteamID64, and each SteamID64 has at most one **pending** application per verification state (#52), so an anonymous application for someone else's SteamID never blocks the owner; a whitelist admin approves (granting a time-bounded role) or rejects it. Auto-expiry of an approved grant is handled by `worker-role-expirer` via `players.role_expires_at` — this table only records the request and its decision.

**Columns**

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | NO | `gen_random_uuid()` | Primary key |
| `steam_id64` | `bigint` | NO | | Applicant SteamID64 |
| `player_id` | `uuid` | YES | `null` | FK → `players.id` ON DELETE SET NULL; best-effort resolution at submit |
| `contact` | `text` | YES | `null` | Optional contact string (Discord, Steam profile, …) |
| `body` | `text` | NO | | Application message |
| `requested_role_id` | `uuid` | YES | `null` | FK → `roles.id` ON DELETE SET NULL |
| `status` | `text` | NO | `'pending'` | CHECK IN (`pending`,`approved`,`rejected`) |
| `reviewer_player_id` | `uuid` | YES | `null` | FK → `players.id` ON DELETE SET NULL |
| `review_note` | `text` | YES | `null` | Reviewer note |
| `granted_role_id` | `uuid` | YES | `null` | FK → `roles.id` ON DELETE SET NULL; role granted on approval |
| `granted_until` | `timestamptz` | YES | `null` | Mirrors `players.role_expires_at`; `null` = permanent |
| `source` | `text` | NO | `'public'` | CHECK IN (`public`,`panel`) |
| `verified` | `boolean` | NO | `false` | Submitted from a Steam login for this same SteamID64 (migration 0123) |
| `created_at` | `timestamptz` | NO | `now()` | |
| `decided_at` | `timestamptz` | YES | `null` | Set when approved/rejected |

**Indexes**

- `whitelist_applications_status_created_idx` on `(status, created_at)`
- `whitelist_applications_steam_id64_idx` on `(steam_id64)`
- `whitelist_applications_pending_verified_steam_unique_idx` UNIQUE on `(steam_id64) WHERE status = 'pending' AND verified`
- `whitelist_applications_pending_unverified_steam_unique_idx` UNIQUE on `(steam_id64) WHERE status = 'pending' AND NOT verified` — together: one open application per SteamID64 per verification state (migration 0120 replaced the single `whitelist_applications_pending_steam_unique_idx`)

---
## `ban_appeals`

MOD-5 (#62) ban-appeal portal queue. Rows are created by `POST /api/v1/public/appeals` for the Steam account the submitter signed in with (a banned player gets a `self_service` session; #40) and worked through the panel queue gated on `mod:unban`. Approving an appeal is an unban: it runs the MOD-2 (#59) revert path (`Bans.cfg` line removal, `moderation_actions.reverted_at`/`reverted_by`, an `unban` ledger row and the `moderation.unban` EVT-1 envelope), so no ban state is stored here.

`player_id` is **nullable on purpose**: the portal accepts a submission for any SteamID64, including one the panel has never seen, so its response cannot be walked to discover who is banned. The anti-spam partial unique index therefore keys on `steam_id64`, which is always present — a `player_id` index would not collide on NULLs.

**Columns**

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | NO | `gen_random_uuid()` | Primary key |
| `number` | `bigserial` | NO | `nextval(...)` | Human-readable queue number (as `issues.number`) |
| `player_id` | `uuid` | YES | `null` | FK → `players.id` ON DELETE CASCADE; best-effort resolution at submit |
| `moderation_action_id` | `uuid` | YES | `null` | FK → `moderation_actions.id` ON DELETE SET NULL; the appealed ban, resolved best-effort |
| `steam_id64` | `bigint` | NO | | SteamID64 exactly as submitted |
| `body` | `text` | NO | | Appeal text; CHECK `char_length(body) <= 4000` |
| `contact` | `text` | YES | `null` | Optional contact string; CHECK `<= 200` |
| `status` | `text` | NO | `'pending'` | CHECK IN (`pending`,`in_review`,`approved`,`rejected`) |
| `handler_player_id` | `uuid` | YES | `null` | FK → `players.id` ON DELETE SET NULL; who took/decided it |
| `decision_note` | `text` | YES | `null` | **Public** reply, shown on `/appeal/<token>`; CHECK `<= 2000` |
| `internal_note` | `text` | YES | `null` | Never leaves the panel; CHECK `<= 2000` |
| `tracking_token` | `text` | YES | `null` | Legacy plaintext column, always NULL since migration 0134 (a trigger hashes and clears any value written); to be dropped in a later release |
| `tracking_token_hash` | `text` | NO | | sha256 hex of the `randomBytes(24).toString('base64url')` token, which is returned once and is the applicant's only handle; unique |
| `submitter_ip` | `inet` | YES | `null` | Abuse forensics; cleared by `worker-event-partition` 30 days after the decision, 90 days after submission at the latest |
| `created_at` | `timestamptz` | NO | `now()` | |
| `updated_at` | `timestamptz` | NO | `now()` | |
| `decided_at` | `timestamptz` | YES | `null` | Set on `approved`/`rejected` |

**Indexes**

- `ban_appeals_number_key` UNIQUE on `(number)`
- `ban_appeals_tracking_token_hash_key` UNIQUE on `(tracking_token_hash)` (added in migration 0134; the legacy `ban_appeals_tracking_token_key` stays until the plaintext column is dropped in a later release)
- `ban_appeals_status_created_idx` on `(status, created_at)`
- `ban_appeals_player_idx` on `(player_id)`
- `ban_appeals_action_idx` on `(moderation_action_id)`
- `ban_appeals_open_steam_unique_idx` UNIQUE on `(steam_id64) WHERE status IN ('pending','in_review')` — one open appeal per SteamID64

## `geoip_settings`

Singleton row (`id = 00000000-0000-0000-0000-0000006e01ff`, `GEOIP_SETTINGS_SINGLETON_ID`) holding the MaxMind GeoLite2 configuration, managed through `GET`/`PUT /api/v1/integrations/geoip` (`integration:manage`; an unauthenticated request gets `401`).

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | NO | | Singleton id |
| `account_id` | `text` | YES | `null` | MaxMind account id. **Required for refresh**: the download endpoint (`https://download.maxmind.com/geoip/databases/GeoLite2-City/download`) authenticates with HTTP Basic (account id + license key), so a license key without an account id is treated as no credentials |
| `license_key_encrypted` | `bytea` | YES | `null` | License key, AES-256-GCM; sent only in the `Authorization` header, never in the URL |
| `db_path` | `text` | YES | `null` | Where the refreshed MMDB was stored |
| `last_refreshed_at` | `timestamptz` | YES | `null` | Last successful refresh |
| `enabled` | `boolean` | NO | `false` | |
| `key_version` | `integer` | NO | `1` | |
| `country_switch_window_hours` | `integer` | NO | `24` | Geo-anomaly threshold |
| `multi_country_threshold` | `integer` | NO | `3` | Geo-anomaly threshold |
| `updated_at` | `timestamptz` | NO | `now()` | |

**Resolving connect IPs.** The log-ingest worker opens the GeoLite2 City database at `GEOIP_DB_PATH` once at start (`createMmdbLookup`, `maxmind` package) and stores the country/city of each `player.connected` IP in `player_ip_history`; without the file the geo fields stay `NULL`. docker compose bind-mounts `${GEOIP_DB_DIR:-/var/lib/squad-panel/geoip}` read-only at `/geoip`, so place `GeoLite2-City.mmdb` there (restart the worker after replacing it). Scheduled download with the key stored above is not wired: `refreshGeoLite2Db` and `shouldRefreshGeoIpDb` remain unused by any worker.

`refreshGeoLite2Db` (`packages/db/src/geoip/refresh.ts`) returns one of `skipped_no_key` (account id or license key missing), `download_failed` (non-2xx HTTP status), `archive_too_large` (the archive exceeds `GEOIP_MAX_ARCHIVE_BYTES`, 200 MiB, by `Content-Length` or after buffering) or `ok`. The request aborts after `GEOIP_DOWNLOAD_TIMEOUT_MS` (30 s).

## Balancer tables (GAME-2)

GAME-2 (#81) team balancer, migration `0103_balancer`. The panel is a **review
and configuration surface only** — it stores proposals and decisions and never
executes a team change (`RCON_OPERATOR_COMMANDS` carries no team-change verb).

### `balancer_settings`

Singleton (`id smallint PK DEFAULT 1`, CHECK `id = 1`), modelled on
`economy_settings`. Columns: `enabled boolean NOT NULL DEFAULT false`,
`win_streak_threshold int NOT NULL DEFAULT 3` (CHECK `>= 1`),
`ticket_diff_threshold int NOT NULL DEFAULT 150` (CHECK `>= 0`),
`one_sided_rounds_threshold int NOT NULL DEFAULT 2` (CHECK `>= 1`),
`quorum int NOT NULL DEFAULT 5` (CHECK `>= 0`),
`pass_threshold_pct int NOT NULL DEFAULT 60` (CHECK `0..100`),
`require_moderator_veto boolean NOT NULL DEFAULT false`,
`prefer_squad_grouping boolean NOT NULL DEFAULT true`,
`player_level_enabled boolean NOT NULL DEFAULT false`,
`updated_by_player_id uuid` → `players.id` ON DELETE SET NULL, `updated_at timestamptz`.

The three `*_threshold` values feed `evaluateBalancerSignals` in
`@squad/shared-types`; `quorum` / `pass_threshold_pct` /
`require_moderator_veto` describe the runtime vote model SquadJS owns and are
stored here so operators configure one place.

### `balancer_proposals`

One row per dry-run snapshot delivered by
`POST /api/v1/integrations/balancer/proposals`. Columns: `id uuid PK`,
`source_snapshot_id text NOT NULL` (exporter idempotency key),
`server_id uuid NOT NULL` → `servers.id` ON DELETE CASCADE,
`match_id uuid` → `matches.id` ON DELETE SET NULL, `layer text`, `gamemode text`,
`mode text NOT NULL` (CHECK IN `squad`,`player`),
`schema_version int NOT NULL DEFAULT 1` (CHECK `>= 1`),
`generated_at timestamptz NOT NULL`, `signals jsonb NOT NULL DEFAULT '{}'`,
`proposal jsonb NOT NULL DEFAULT '[]'`,
`status text NOT NULL DEFAULT 'open'` (CHECK IN `open`,`reviewed`,`dismissed`,`superseded`),
`received_at`, `created_at`. Indexes: unique `source_snapshot_id`,
`(server_id, generated_at DESC)`, `(status, generated_at DESC)` and
`(generated_at DESC, id DESC)` for the unfiltered keyset listing (migration
`0128`). Retention: each newly ingested snapshot deletes that server's
`superseded`/`dismissed` rows received more than 30 days earlier.

`signals` and `proposal` are stored verbatim and versioned by `schema_version`,
so a change in the exporter's payload is a value change rather than a
migration. `proposal` entries are
`{subject_type, subject_id, label, current_team, target_team, state}` with
`state ∈ {on_target, no_change, should_move}` — the only input to the review
UI's green/gray/red colouring.

**Indexes**

- `balancer_proposals_source_snapshot_key` UNIQUE on `(source_snapshot_id)` — makes redelivery idempotent
- `balancer_proposals_open_key` UNIQUE on `(server_id, mode)` WHERE `status = 'open'` — one current snapshot per granularity (migration 0136)
- `balancer_proposals_server_generated_idx` on `(server_id, generated_at DESC)`
- `balancer_proposals_status_idx` on `(status, generated_at DESC)`

### `balancer_decisions`

Append-only operator decisions. Columns: `id uuid PK`,
`proposal_id uuid NOT NULL` → `balancer_proposals.id` ON DELETE CASCADE,
`decision text NOT NULL` (CHECK IN `acknowledge`,`veto`,`dismiss`),
`veto_reason_kind text` (CHECK NULL or IN `seeding`,`event`,`clan_match`,`other`),
`veto_reason text`, `decided_by_player_id uuid` → `players.id` ON DELETE SET NULL,
`created_at timestamptz`. CHECK `balancer_decisions_veto_reason_required`
(`decision <> 'veto' OR veto_reason IS NOT NULL`) enforces the veto-reason rule
at the storage layer, not only in the route. Index
`balancer_decisions_proposal_idx` on `(proposal_id, created_at DESC)`.

## Migration history

Applied in order by `pnpm db:migrate`. Journal: [`packages/db/drizzle/meta/_journal.json`](../../../packages/db/drizzle/meta/_journal.json).

| # | Tag | Date (UTC epoch) | Description |
|---|---|---|---|
| 0000 | `0000_init` | 2026-04-20 | Full initial schema: users/sessions/orgs/RBAC/servers/players/events/audit_log with hash-chain triggers |
| 0001 | `0001_seed_system_roles` | 2026-04-20 | No-op slot; actual seeding deferred to API setup wizard (was per-org at the time) |
| 0002 | `0002_server_runtime` | 2026-04-24 | `ALTER TABLE servers ADD COLUMN runtime text NOT NULL DEFAULT 'container'` + `container_id`; adds `servers_runtime_enum` CHECK |
| 0003 | `0003_config_versions` | 2026-04-24 | Creates `config_versions` table with append-only triggers |
| 0004 | `0004_config_versions_cascade` | 2026-04-25 | Fixes `DELETE /servers/:id` bug — recreation of `config_versions_reject_delete` trigger with `WHEN (pg_trigger_depth() = 0)` |
| 0005 | `0005_backfill_config_role_perms` | 2026-04-25 | Backfills `server:config:write` and `server:config:history` permissions onto Owner/Senior Admin/Admin/Viewer system roles |
| 0006 | `0006_rcon_host_bridge_network` | 2026-04-26 | Migrates `rcon_host` values from `127.0.0.1` → `host.docker.internal` for compose bridge network access |
| 0007 | `0007_rcon_host_null_default` | 2026-04-27 | Reverts 0006: makes `rcon_host` nullable, sets existing rows to NULL so each caller uses its own `RCON_HOST_DEFAULT` env |
| 0008 | `0008_steam_only_auth` | 2026-04-28 | Drops `users`/`user_identities`/`user_api_tokens`/`user_role_assignments`/`organization_members`; recreates `sessions`, `player_api_tokens`, `audit_log`, `config_versions` anchored on `players.steam_id64` |
| 0009 | `0009_panel_rbac` | 2026-04-29 | Creates `panel_meta`, drops multi-tenancy (`organizations`, `player_role_assignments`, `role_server_scopes`), reshapes `roles` (drops `org_id`/`clearance_level`, adds `color`), adds `players.role_id`, seeds 5 system roles with full permission sets |
| 0010 | `0010_drop_servers_org_id` | 2026-04-29 | Drops `servers.org_id` column and old composite indexes; creates `servers_slug_key` and `servers_status_idx` |
| 0011 | `0011_servers_is_canary` | 2026-04-29 | Carry-forward: `ALTER TABLE servers ADD COLUMN IF NOT EXISTS is_canary boolean NOT NULL DEFAULT false` |
| 0012 | `0012_host_manage_permission` | 2026-04-29 | Grants `host:manage` permission to Owner and Senior Admin system roles |
| 0013 | `0013_servers_soft_delete` | 2026-04-30 | Adds `servers.deleted_at` / `deleted_by_steam_id64` / `deletion_backup_marker_id`; replaces full unique `servers_slug_key` with partial `servers_slug_active_key` (where `deleted_at IS NULL`); adds `servers_deleted_at_idx` |
| 0017 | `0017_diagnostic_events` | 2026-04-28 | Creates `diagnostic_events` partitioned table (range on `ts`, daily) with composite PK, severity check, FK → `servers.id` ON DELETE SET NULL, and 25-day bootstrap of partitions |
| 0018 | `0018_diagnostic_events_utc_invariant` | 2026-04-28 | No-op (SELECT 1). Documents the UTC-bounds invariant for `diagnostic_events` partitions enforced by `worker-event-partition`. Required because `0017`'s bootstrap used session-TZ-dependent `current_date` |
| 0038 | `0038_dossier_weapon_vehicle_stats` | 2026-07 | DOSSIER-2: creates the three dossier aggregate tables (`player_weapon_stats`, `player_vehicle_stats`, `player_vehicle_kills`), uuid-keyed with nullable `damage` (see [Dossier aggregates](#dossier-aggregates-dossier-2)) |
| 0077 | `0077_seed4_notifications` | 2026-07-14 | Adds `seed_subscriptions`, schedule notification lead time, built-in AUTO-3 seed-call rules, and the Discord `seed_needed` template |
| 0087 | `0087_whitelist_applications` | 2026-07-25 | WL-3: creates `whitelist_applications` (status/source CHECKs, partial-unique pending index, FKs to `players`/`roles`) and adds `panel_meta.whitelist_applications_enabled` / `whitelist_application_default_days` |
| 0106 | `0106_ban_appeals` | 2026-07-27 | MOD-5: creates `ban_appeals` (status CHECK, body/contact/note length CHECKs, partial-unique open-appeal index on `steam_id64`, FKs to `players`/`moderation_actions`) |
| 0104 | `0104_vip_subscriptions` | 2026-07-27 | VIPSUB-5: creates `vip_subscriptions` (status/period/price CHECKs, due + player indexes, partial-unique one-active index) and adds `sessions.scope` (`panel` / `self_service`, default `panel`) |
| 0103 | `0103_balancer` | 2026-07-27 | GAME-2: creates `balancer_settings`, `balancer_proposals` and `balancer_decisions` in one slot (see [Balancer tables](#balancer-tables-game-2)) |
