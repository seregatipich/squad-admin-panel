# API — Data Model

Request and response shapes are Zod schemas: shared ones in `packages/shared-types/src/api.ts` (`serverRow`, `playerRow`, `auditEntry`, the `paginated()` factory), route-specific ones inline in `apps/api/src/routes/`. This page keeps only constraints and invariants that are not obvious from those files.

## Request DTOs

### `serverCreateInput`

`POST /api/v1/servers`, in `packages/shared-types/src/api.ts`.

- `display_name` 1–120 chars; `slug` `^[a-z0-9][a-z0-9-]{0,63}$`; `description` ≤500; `game_port`/`query_port`/`beacon_port`/`rcon_port` integers 1024–65535 (all required).
- `multihome` IPv4/IPv6 literal (default `"0.0.0.0"`); `max_players` 1–100 (default 100); `tickrate` 10–120 (default 50).
- `extra_args` accepts only `""`; `launch_args_override`, `cpu_affinity`, `cpu_weight`, `niceness`, `io_weight` accept only `null`; anything else is 400 (the container is never started with them). `memory_high_mb`/`memory_max_mb` are `null` at creation; set them with `PUT /servers/:id/settings`.

### `createRole` body

`POST /api/v1/roles`, in `apps/api/src/routes/roles.ts`.

- `name` 1–64 chars, unique, safe as an `Admins.cfg` group name; `color` one of 16 palette names or `#RRGGBB`; `description` ≤256; `squad_permissions` string[] (live-Squad keys, deduplicated, default `[]`).
- `panel_access` (default `false`) and the flags `can_view_ips`, `can_assign_roles`, `can_edit_roles`, `can_manage_ban_sources`, `can_manage_integrations`, `can_manage_clans`, `can_manage_media`, `can_manage_infrastructure` (default `false`). Each flag needs `panel_access` (400 otherwise) and must already be held by the caller (privilege ceiling).
- `explicit_permissions` (default `false`) and `panel_permissions` (`PermissionKey[]`, deduplicated, default `[]`): with the mode on, the role holds exactly those keys that pass the flag gates instead of every ungated key (see [rbac](../rbac/README.md)). Unknown keys are 400; a non-empty `panel_permissions` on a role without the mode is 400 `panel_permissions_require_explicit_permissions`; the caller must hold every key (privilege ceiling, 403 `role_exceeds_actor_permissions`). `GET /api/v1/roles*` returns both fields.

### `updateRole` body

`PUT /api/v1/roles/:id`; every field of `createRole` is optional, judged on the merged (stored + requested) state; `squad_permissions` and `panel_permissions` replace the whole list (absent leaves it as it is, `[]` clears it). `expected_etag` (required): the `etag` the client loaded; if the role changed since, the update is refused with `409 { error:'role_changed', role }` carrying the current role.

### `createApiToken` body

`POST /api/v1/me/tokens`, in `apps/api/src/routes/me-tokens.ts`: `name` 1–100 (trimmed), `scopes` string[] (subset of the caller's permissions, deduplicated). The creation response also carries `plaintext`, shown once.

## Response shapes

- **`Me`** (`GET /api/v1/me`, `routes/auth.ts`): see [api.md](api.md#authentication-and-account). `permissions` is the deduplicated list of keys from the player's current role, evaluated on every request.
- **Server list item** (`GET /api/v1/servers`): `serverRow` plus `rcon_state`, `player_count`, `last_poll_at` joined from Redis. `status` is one of `pending`, `installing`, `ready`, `starting`, `running`, `stopping`, `stopped`, `failed`. `rcon_state` is one of `connected`, `authenticating`, `reconnecting`, `disconnected`, `failed`, `not_polled`; `not_polled` is a real value (not `null`) returned whenever the server is not `running|starting`.
- **Server detail** (`GET /api/v1/servers/:id`): `{ server, settings, rcon_status, container, host }`; the client-side mirror is in `apps/web/src/app/(dashboard)/servers/[id]/page.tsx`. `container` is the bridge inspect+stats (`state`, `running`, `started_at`, `finished_at`, `image`, `pid`, `restart_count`, `exit_code`, `cpu_percent`, `mem_used_bytes`, `mem_limit_bytes`).
### Role item

`GET /api/v1/roles` and `GET /api/v1/roles/:id`: `id`, `name`, `color`, `description`, `is_system_role`, `panel_access`, the `can_*` flags, `combat_view` (read-only: no route sets it; the role editor reads it to grey out an inert `combat:view` row), `squad_permissions`, `assigned_users_count`, `etag`. `is_system_role: true` with `name: "Owner"` is the protected role that cannot be edited or deleted. `etag` fingerprints everything an edit can change (name, colour, description, every flag column including `combat_view`, the explicit `role_permissions` keys, the squad permissions; `apps/api/src/lib/role-etag.ts`). The `roles` table has no `updated_at`, so `expected_etag` is compared against this hash under a row lock inside the update transaction. `GET /roles/:id` and a successful `PUT` also send it as the `ETag` header.
- **User item** (`GET /api/v1/users`): `{ steam_id64, canonical_name, last_seen_at, role: {id, name, color, is_system_role}, assigned_at, assigned_by, discord_linked }`; `assigned_at`/`assigned_by` are always `null`.
- **Paginated wrapper**: `{ items, total, page, page_size }`.
- **Audit entry** (`GET /api/v1/audit`): `id` (bigserial, serialized as a string), `created_at`, `actor_kind` (`steam`|`system`), `actor_player_id`, `actor_token_id`, `actor_system_label`, `actor_name` (the player's `canonical_name` when `actor_kind` is `steam`, otherwise `null`), `actor_ip`, `action_type`, `target_type`, `target_id`, `context`, `status_code`, `duration_ms`, `prev_hash`, `row_hash`. `actor_ip` is `null` unless the caller also holds `player:view_ips` (`lib/ip-visibility.ts`); `GET /audit/verify-chain` still hashes the stored value server-side.
- **API token item** (`GET /api/v1/me/tokens`): `id`, `name`, `scopes`, `last_used_at`, `created_at`, `revoked_at`.

### Server soft-delete result

`DELETE /api/v1/servers/:id`, `DeleteResult` in [`lib/server-delete.ts`](../../../apps/api/src/lib/server-delete.ts): `ok`, `backup_marker_id`, `files_backed_up`, `files_attempted`, `container_removed`, `configs_dir_removed`, `saved_dir_removed`, `ufw_rules_removed`, `errors[]`. Each error is `{phase, error}` with `phase` one of `container_stop`, `container_rm`, `sidecar_rm`, `sidecar_dir_delete`, `configs_dir_delete`, `saved_dir_delete`, `ufw_<proto>_<port>`, `sync_queue_cleanup`. A non-empty `errors[]` does NOT roll back the soft-delete UPDATE. If the config backup reads zero files the route answers 500 `{ error:'delete_failed', message }` and the row stays alive.

### Server restore results

- `POST /servers/archive/:id/restore`: `{ id, archive_id, slug, display_name, status:'pending', next_steps[] }` (route handler in `routes/server-archive.ts`).
- `POST /servers/:id/restore-configs`, `RestoreConfigsResult` in [`lib/server-restore.ts`](../../../apps/api/src/lib/server-restore.ts): `{ ok, archive_server_id, files_restored, files_skipped, files_missing, config_version_ids, errors }`. `files_skipped` always holds `License.cfg` and `Rcon.cfg` (the new server keeps its license and its freshly generated RCON password); `files_missing` lists `ALLOWED_CONFIG_FILES` entries with no `deletion-backup-marker` row; `errors[]` is `{file, error}` from the snapshot read or `bridge.fileAtomicWrite` (the file's snapshot and history row roll back with it) and the loop continues. Unrecorded on-disk bytes are kept as a `system` version before the overlay (#200).

### Archive items

`GET /api/v1/servers/archive` returns `items[]` with `id`, `display_name`, `slug`, `description`, `status`, `tags`, `created_at`, `deleted_at`, `deleted_by_steam_id64`, `deletion_backup_marker_id`. `status` is frozen at the value at deletion time; the two `deleted_*`/marker fields may be `null` for system-driven deletions. `GET /servers/archive/:id` returns `{ server, settings, backups[] }`; `backups[]` is deduplicated to the newest row per filename (`id`, `filename`, `sha256_hex`, `message`, `created_at`, `author_steam_id64`, `author_label`).

## WebSocket frame shapes

- **Install progress** (`/api/v1/servers/:id/install/ws`): line `{ ts, step, stream, message }`; completion `{ done:true, final:'done' }`; error `{ done:true, final:'error', error }`.
- **Container log tail** (`/api/v1/servers/:id/logs/ws`): `{ ts, stream, message }`; the socket closes when the container exits or the client disconnects.

## Audit `context` conventions

`audit_log.context` is a JSON object whose content depends on `action_type`:

| `action_type` | Context fields |
|---|---|
| `config.write` | `{before_sha256, after_sha256, file_name, server_id}`; content is never stored |
| `config.drift_accept` / `drift_revert` / `reset_default` | generic route envelope `{requestId, method, url, statusCode, userAgent}`; the file is the `:name` URL segment, target is the server |
| `server.create` | `{server_id, slug, display_name}` |
| `server.delete` | the full `DeleteResult` |
| `server.restore` | `{archive_id, new_server_id, slug, display_name}` |
| `server.restore_configs` | `{server_id, archive_server_id, files_restored, files_skipped, files_missing, errors[]}` |
| `server.start` / `stop` / `restart` | `{server_id, container_id}` |
| `role.create` / `update` / `delete` | `{role_id, name}` |
| `user.api_token.create` / `revoke` | `{token_id, name, scopes}` / `{token_id}` |
| `user.logout` | `{session_id}` |
| `player.role.assign` / `revoke` | `{steam_id64, role_id, role_name}` / `{steam_id64, former_role_id}` |

Mutating routes declare `config.audit` as `{action, resource}` (declarative `onResponse` hook) or `'manual'` (the handler calls `writeAuditEntry`); `false` is reserved for reads and an allowlist of machine-integration endpoints. A route that must commit its audit row in the same transaction as its change keeps the declarative config and calls `auditRequestInTransaction` (`lib/request-audit.ts`); the hook then skips the request. `apps/api/test/audit-coverage.test.ts` fails on a missing declaration, `false` off the allowlist, or `'manual'` in a module that never calls `writeAuditEntry`.
