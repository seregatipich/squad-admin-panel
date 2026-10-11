# API — Data Model

All request/response shapes defined here are validated with Zod. The canonical Zod schemas live in `packages/shared-types/src/api.ts`; route-specific schemas are defined inline in `apps/api/src/routes/`.

---

## Request DTOs

### `serverCreateInput`

Used by `POST /api/v1/servers`. Source: `packages/shared-types/src/api.ts`.

| Field | Type | Required | Constraints |
|---|---|---|---|
| `display_name` | string | yes | 1–120 characters |
| `slug` | string | yes | `^[a-z0-9][a-z0-9-]{0,63}$` |
| `description` | string \| null | no | max 500 characters |
| `game_port` | integer | yes | 1024–65535 |
| `query_port` | integer | yes | 1024–65535 |
| `beacon_port` | integer | yes | 1024–65535 |
| `rcon_port` | integer | yes | 1024–65535 |
| `multihome` | string | no | IPv4/IPv6 literal, default `"0.0.0.0"` (#53) |
| `max_players` | integer | no | 1–100, default 100 |
| `tickrate` | integer | no | 10–120, default 50 |
| `extra_args` | `""` | no | only the unset value; anything else → 400 (#53) |
| `launch_args_override`, `cpu_affinity`, `cpu_weight`, `niceness`, `io_weight` | `null` | no | only `null`; a value → 400 — the container is never started with these (#53) |
| `memory_high_mb`, `memory_max_mb` | `null` | no | only `null` at creation; set the limits afterwards with `PUT /servers/:id/settings` (#157) |

### `createRole` body

Used by `POST /api/v1/roles`. Source: `apps/api/src/routes/roles.ts`.

| Field | Type | Required | Constraints |
|---|---|---|---|
| `name` | string | yes | 1–64 characters, unique, safe as an `Admins.cfg` group name |
| `color` | RoleColor | yes | one of 16 palette names or `#RRGGBB` |
| `description` | string | no | max 256 characters |
| `squad_permissions` | string[] | no (default `[]`) | live-Squad permission keys, deduplicated |
| `panel_access` | boolean | no (default `false`) | |
| `can_view_ips`, `can_assign_roles`, `can_edit_roles`, `can_manage_issues`, `can_manage_ban_sources`, `can_manage_integrations`, `can_manage_clans`, `can_manage_economy`, `can_manage_media`, `can_handle_reports`, `can_manage_infrastructure` | boolean | no (default `false`) | each needs `panel_access` (400 otherwise); each must already be held by the caller (privilege ceiling) |

### `updateRole` body

Used by `PUT /api/v1/roles/:id`. All fields optional.

| Field | Type | Constraints |
|---|---|---|
| `name` | string | 1–64 characters |
| `color` | RoleColor | valid color |
| `description` | string \| null | max 256 characters |
| `squad_permissions` | string[] | replaces the role's whole live-Squad list |
| `panel_access` and every flag of `createRole` | boolean | same rules, judged on the merged (stored + requested) state |
| `expected_etag` | string | the `etag` the client loaded; when the role changed since, the update is refused with `409 { error: 'role_changed', role }` carrying the current role. Omit it for last-writer-wins. |

### `createApiToken` body

Used by `POST /api/v1/me/tokens`. Source: `apps/api/src/routes/me-tokens.ts`.

| Field | Type | Required | Constraints |
|---|---|---|---|
| `name` | string | yes | 1–100 characters (trimmed) |
| `scopes` | string[] | yes | subset of the caller's own permissions; deduped server-side |

---

## Response shapes

### `Me`

Returned by `GET /api/v1/me`. Source: `apps/api/src/routes/auth.ts`.

```json
{
  "steam_id64": "76561198012345678",
  "canonical_name": "PlayerName",
  "avatar_url": "https://avatars.steamstatic.com/...",
  "permissions": ["server:view", "config:view", "player:view"]
}
```

`permissions` is the de-duplicated array of permission keys granted by the player's current role, evaluated fresh on every request.

### Server list item

Returned in `items[]` by `GET /api/v1/servers`. Base shape from `serverRow` schema plus RCON and player state joined by the status reconciler.

```json
{
  "id": "0190abcd-...",
  "display_name": "My Squad Server",
  "slug": "my-squad",
  "description": null,
  "status": "running",
  "tags": [],
  "game_port": 7787,
  "query_port": 27165,
  "beacon_port": 15000,
  "rcon_port": 21114,
  "max_players": 100,
  "tickrate": 50,
  "multihome": "0.0.0.0",
  "created_at": "2026-04-01T12:00:00.000Z",
  "updated_at": "2026-04-25T08:30:00.000Z",
  "rcon_state": "connected",
  "player_count": 42,
  "last_poll_at": "2026-04-25T08:30:00.000Z"
}
```

`status` values: `pending`, `installing`, `ready`, `starting`, `running`, `stopping`, `stopped`, `failed`.

`rcon_state` values: `connected`, `authenticating`, `reconnecting`, `disconnected`, `failed`, `not_polled`. The value `not_polled` is returned (not `null`) when the server is not in the `running|starting` state.

### Server detail

Returned by `GET /api/v1/servers/:id`. Shape defined in `apps/web/src/app/(dashboard)/servers/[id]/page.tsx` (client-side mirror).

```json
{
  "server": { /* serverRow fields */ },
  "settings": {
    "server_id": "...",
    "game_port": 7787,
    "query_port": 27165,
    "beacon_port": 15000,
    "rcon_port": 21114,
    "max_players": 100,
    "tickrate": 50,
    "multihome": "0.0.0.0",
    "install_path": "/var/lib/squad-panel/configs/..."
  },
  "rcon_status": {
    "state": "connected",
    "ts": "2026-04-25T08:30:00.000Z",
    "player_count": 42,
    "last_poll_at": "2026-04-25T08:30:00.000Z",
    "tickrate_rt": 50,
    "current_map": "Fallujah_AAS_v1"
  },
  "container": {
    "state": "running",
    "running": true,
    "started_at": "2026-04-25T06:00:00.000Z",
    "finished_at": null,
    "image": "squad-server:latest",
    "pid": 12345,
    "restart_count": 0,
    "exit_code": 0,
    "cpu_percent": 12.5,
    "mem_used_bytes": 2147483648,
    "mem_limit_bytes": 8589934592
  },
  "host": {
    "address": "192.168.1.100",
    "hostname": "panel-host"
  }
}
```

### Role item

Returned in the array by `GET /api/v1/roles` and as a single object by `GET /api/v1/roles/:id`.

```json
{
  "id": "0190abcd-...",
  "name": "Moderator",
  "color": "sky",
  "description": "Can kick and ban players.",
  "is_system_role": false,
  "panel_access": true,
  "can_view_ips": false,
  "can_assign_roles": false,
  "can_edit_roles": false,
  "can_manage_issues": false,
  "can_manage_ban_sources": false,
  "can_manage_integrations": false,
  "can_manage_clans": false,
  "can_manage_economy": false,
  "can_manage_media": false,
  "can_handle_reports": true,
  "can_manage_infrastructure": false,
  "squad_permissions": ["ban", "kick"],
  "assigned_users_count": 5,
  "etag": "c1Xq0n2v6mVhQ3lB8p9aZw"
}
```

`is_system_role: true` with `name: "Owner"` identifies the protected system role that cannot be edited or deleted.

`etag` fingerprints everything an edit can change — name, colour, description, every flag column (including `combat_view`), the explicit `role_permissions` keys and the squad permissions (`apps/api/src/lib/role-etag.ts`). The `roles` table has no `updated_at`, so this hash is what `expected_etag` is compared against; the check runs under a row lock inside the update transaction. `GET /api/v1/roles/:id` and a successful `PUT` also send it as the `ETag` header.

### User item

Returned in the array by `GET /api/v1/users`.

```json
{
  "steam_id64": "76561198012345678",
  "canonical_name": "PlayerName",
  "last_seen_at": "2026-04-25T08:00:00.000Z",
  "role": {
    "id": "0190abcd-...",
    "name": "Moderator",
    "color": "sky",
    "is_system_role": false
  },
  "assigned_at": null,
  "assigned_by": null
}
```

### Player item

Returned in `items[]` by `GET /api/v1/players`. Source: `playerRow` schema in `packages/shared-types/src/api.ts`.

```json
{
  "steam_id64": "76561198012345678",
  "canonical_name": "PlayerName",
  "eos_id": "0002abcdef...",
  "first_seen_at": "2026-01-01T00:00:00.000Z",
  "last_seen_at": "2026-04-25T08:00:00.000Z",
  "total_time_played_seconds": 36000
}
```

### Server soft-delete result

Returned by `DELETE /api/v1/servers/:id`. Source: `DeleteResult` in [`apps/api/src/lib/server-delete.ts`](../../../apps/api/src/lib/server-delete.ts).

```json
{
  "ok": true,
  "backup_marker_id": "0190abcd-...",
  "files_backed_up": 19,
  "files_attempted": 19,
  "container_removed": true,
  "configs_dir_removed": true,
  "saved_dir_removed": true,
  "ufw_rules_removed": 4,
  "errors": []
}
```

Each entry in `errors[]` is `{phase: 'container_stop'|'container_rm'|'sidecar_rm'|'sidecar_dir_delete'|'configs_dir_delete'|'saved_dir_delete'|'ufw_<proto>_<port>'|'sync_queue_cleanup', error: string}`. Phases 2-4 are best-effort: a non-empty `errors[]` does NOT roll back the soft-delete UPDATE on `servers`. If phase 1 (the config backup) reads zero files the route returns 500 `{ error: 'delete_failed', message: '...' }` and the row stays alive.

### Server restore result

Returned by `POST /api/v1/servers/archive/:id/restore`. Source: route handler in [`apps/api/src/routes/server-archive.ts`](../../../apps/api/src/routes/server-archive.ts).

```json
{
  "id": "0190xxxx-...",
  "archive_id": "0190abcd-...",
  "slug": "alpha-restored",
  "display_name": "Alpha (restored)",
  "status": "pending",
  "next_steps": [
    "POST /api/v1/servers/:id/install",
    "POST /api/v1/servers/:id/restore-configs { from_archive_id }",
    "POST /api/v1/servers/:id/start"
  ]
}
```

### Restore-configs result

Returned by `POST /api/v1/servers/:id/restore-configs`. Source: `RestoreConfigsResult` in [`apps/api/src/lib/server-restore.ts`](../../../apps/api/src/lib/server-restore.ts).

```json
{
  "ok": true,
  "archive_server_id": "0190abcd-...",
  "files_restored": 18,
  "files_skipped": ["License.cfg", "Rcon.cfg"],
  "files_missing": [],
  "config_version_ids": ["0190ef01-...", "0190ef02-..."],
  "errors": []
}
```

`files_skipped` always contains `License.cfg` and `Rcon.cfg` (the new server keeps its own license from `server_credentials` and its freshly-generated RCON password, #10). `files_missing` lists `ALLOWED_CONFIG_FILES` entries that had no `deletion-backup-marker` row in the archive. `errors[]` carries `{file, error}` from any `bridge.fileAtomicWrite` failure; the loop continues on error.

### Archive server item

Returned in `items[]` by `GET /api/v1/servers/archive`.

```json
{
  "id": "0190abcd-...",
  "display_name": "Alpha",
  "slug": "alpha",
  "description": null,
  "status": "running",
  "tags": [],
  "created_at": "2026-04-20T10:00:00.000Z",
  "deleted_at": "2026-04-26T12:00:00.000Z",
  "deleted_by_steam_id64": "76561198012345678",
  "deletion_backup_marker_id": "0190dead-..."
}
```

`status` reflects the value at the moment of deletion (the row is frozen). `deleted_by_steam_id64` and `deletion_backup_marker_id` may be `null` for system-driven deletions or batches where every config read failed (the latter cannot happen in practice — phase 1 raises before phase 5 in that case).

### Archive detail

Returned by `GET /api/v1/servers/archive/:id`.

```json
{
  "server": { "id": "...", "display_name": "...", "slug": "...", "description": null,
              "deleted_at": "...", "deleted_by_steam_id64": "...", "deletion_backup_marker_id": "...", "tags": [] },
  "settings": { "install_path": "/var/lib/squad-panel/configs/...", "game_port": 7787,
                "query_port": 27165, "beacon_port": 15000, "rcon_port": 21114,
                "max_players": 100, "tickrate": 50, "multihome": "0.0.0.0" },
  "backups": [
    { "id": "0190dead-...", "filename": "Server.cfg", "sha256_hex": "abcd...",
      "message": "deletion-backup-marker 2026-04-26T12:00:00.000Z",
      "created_at": "2026-04-26T12:00:00.000Z",
      "author_steam_id64": "76561198012345678", "author_label": "steam:..." }
  ]
}
```

`backups[]` is deduplicated to the most recent backup row per filename so older deletions of the same server contribute at most one entry per file (the newest).

### Audit entry

Returned in `items[]` by `GET /api/v1/audit`. Source: `auditEntry` schema in `packages/shared-types/src/api.ts`.

```json
{
  "id": "1234567890",
  "created_at": "2026-04-25T08:00:00.000Z",
  "actor_user_id": "0190abcd-...",
  "actor_display_name": "admin@example.com",
  "actor_ip": "192.168.1.50",
  "actor_kind": "user",
  "action_type": "config.write",
  "target_type": "server_config",
  "target_id": "0190abcd-...",
  "status_code": 200,
  "duration_ms": 45
}
```

`actor_kind` values: `user`, `system`, `external`.

`actor_ip` is `null` unless the caller also holds `player:view_ips`, the permission that gates every other IP read (`apps/api/src/lib/ip-visibility.ts`). `GET /api/v1/audit/verify-chain` still hashes the stored value server-side.

`id` is a `bigserial`; it must be serialized as a string to avoid BigInt truncation.

### API token item

Returned in the array by `GET /api/v1/me/tokens`.

```json
{
  "id": "0190abcd-...",
  "name": "CI runner",
  "scopes": ["server:view", "config:view"],
  "last_used_at": "2026-04-20T10:00:00.000Z",
  "created_at": "2026-04-01T09:00:00.000Z",
  "revoked_at": null
}
```

Creation response additionally includes `plaintext: string` — the full token value shown only once.

### Paginated wrapper

Many list endpoints return a paginated envelope (source: `paginated()` factory in `packages/shared-types/src/api.ts`):

```json
{
  "items": [...],
  "total": 150,
  "page": 1,
  "page_size": 50
}
```

---

## WebSocket frame shapes

### Install progress (`/api/v1/servers/:id/install/ws`)

Each frame is a JSON object. Frames arrive as the install progresses.

**Progress line frame:**
```json
{
  "ts": "2026-04-25T08:01:00.000Z",
  "step": "depot_check",
  "stream": "stdout",
  "message": "Verifying depot..."
}
```

**Completion frame:**
```json
{ "done": true, "final": "done" }
```

**Error frame:**
```json
{ "done": true, "final": "error", "error": "container_run failed: ..." }
```

### Container log tail (`/api/v1/servers/:id/logs/ws`)

Each frame:
```json
{
  "ts": "2026-04-25T08:01:00.000Z",
  "stream": "stdout",
  "message": "LogSquad: [2026.04.25-08.01.00:000][001]..."
}
```

The WS closes when the container exits or the client disconnects.

---

## Audit `context` payload conventions

The `context` column in `audit_log` is a JSON object. Its contents depend on `action_type`.

| `action_type` | Context fields |
|---|---|
| `config.write` | `{before_sha256, after_sha256, file_name, server_id}` — content itself is never stored |
| `config.drift_accept` | generic route envelope `{requestId, method, url, statusCode, userAgent}`; the accepted file is the `:name` URL segment, target is the server (CFG-2, #64) |
| `config.drift_revert` | generic route envelope `{requestId, method, url, statusCode, userAgent}`; the reverted file is the `:name` URL segment, target is the server (CFG-2, #64) |
| `config.reset_default` | generic route envelope `{requestId, method, url, statusCode, userAgent}`; the reset file is the `:name` URL segment, target is the server (CFG-2, #64) |
| `server.create` | `{server_id, slug, display_name}` |
| `server.delete` | `{server_id, slug, backup_marker_id, files_backed_up, files_attempted, container_removed, configs_dir_removed, saved_dir_removed, ufw_rules_removed, errors[]}` — full `DeleteResult` mirrored as audit context. |
| `server.restore` | `{archive_id, new_server_id, slug, display_name}` |
| `server.restore_configs` | `{server_id, archive_server_id, files_restored, files_skipped, files_missing, errors[]}` |
| `server.start` / `server.stop` / `server.restart` | `{server_id, container_id}` |
| `role.create` / `role.update` / `role.delete` | `{role_id, name}` |
| `user.api_token.create` | `{token_id, name, scopes}` |
| `user.api_token.revoke` | `{token_id}` |
| `user.logout` | `{session_id}` |
| `player.role.assign` | `{steam_id64, role_id, role_name}` |
| `player.role.revoke` | `{steam_id64, former_role_id}` |

All mutating routes must declare `config.audit` in the Fastify route config: `{action, resource}` for the declarative `onResponse` hook, or `'manual'` when the handler writes its own rows with `writeAuditEntry`. `false` is reserved for reads and an allowlist of machine-integration endpoints. A route that must commit its audit row in the same transaction as its change keeps the declarative config and calls `auditRequestInTransaction` (`lib/request-audit.ts`); the hook then skips the request. The `apps/api/test/audit-coverage.test.ts` suite scans every route `registerRoutes()` registers and fails if any POST/PUT/PATCH/DELETE lacks an audit declaration, uses `false` off the allowlist, or declares `'manual'` in a module that never calls `writeAuditEntry`.
