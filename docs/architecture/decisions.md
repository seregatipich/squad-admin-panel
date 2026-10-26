# Architectural decisions

Standing choices that still shape the code, newest first. Each entry is the decision plus the reason; history stays in git.

## Auth hook is fail-closed

`apps/api/src/plugins/auth.ts` requires a session on every route unless the route declares `config.public: true`; `config.permissions` narrows further. A route that declares nothing is "authenticated, no permission", never public. `git grep 'public: true'` lists every intentionally anonymous route, so the decision is reviewable. Many routes still authorise through an in-handler `Guard()` helper; that stays valid under the fail-closed default. The auth plugin is registered with `fastify-plugin`, so its hook also covers swagger-ui routes. Pinned by `apps/api/test/security/fail-open-default.test.ts`.

## Whitelist: no per-server group template; roles are global

Roles have no `server_id`, and `players.role_id` is one global FK. Every role or whitelist mutation inserts one `admins_cfg_sync_outbox` row per active server (`WHERE deleted_at IS NULL`) in the same transaction (`publishAdminsCfgSyncForAllServers`, `apps/api/src/lib/admins-cfg-sync.ts`), so one action already reaches every server. A per-server template would duplicate that fan-out. Pinned by `apps/api/test/integration/whitelist.test.ts`.

## Map rotation is edited only as a config file

Squad's own `LayerRotation.cfg` (and `LevelRotation.cfg`, `LayerVoting*.cfg`) is the only source of truth for what plays next. The panel does not manage the rotation: there is no rotation editor, rotation calendar, weekly profile or scheduled layer change, and no panel-managed segment in `LayerRotation.cfg`. Operators change the rotation by editing the file in the config editor (`/servers/:id/configs`), like any other config file, with version history, drift detection and reset to the depot default; it applies from the next match. "Next" is read through RCON (`ShowNextMap`); the manual actions on the server page (set next, change now) stay as thin RCON wrappers for a one-off override. Why: one authority (the file Squad reads) cannot drift from a second one, and the owner wants the rotation changed only by editing configs (#206). This replaces the earlier "Map rotation is panel-managed" decision; the `rotation_schedule` / `rotation_profiles` tables and the `set_next_layer` / `change_layer` scheduled-task rows it left behind are inert and are dropped by a later migration. The `layers` catalog (`packages/db/src/schema/layers.ts`, migrations 0042, 0090 and 0167; `name` is the raw Squad layer id: [layer catalog](../components/api/layers.md)) still feeds the set-next / change-now pickers.

## Roles carry both panel access and in-game permissions; Admins.cfg is synthesized

`roles` has the access flags `panel_access`, `can_assign_roles`, `can_edit_roles`, `can_manage_infrastructure`, plus `role_squad_permissions` for the in-game keys. Panel permissions are derived from the flags by `loadUserPermissions`. The Steam login gate is `panel_access`, so a role such as QueuePriority lands a player in `Admins.cfg` without panel login.

- Mutations enqueue an outbox row per active server (same transaction); a post-commit relay publishes to `events:admins-cfg-sync:<server_id>`; `worker-config-sync` regenerates the segment from a fresh DB snapshot and writes via `file_atomic_write` only when the sha256 differs.
- Only the region between `//SQUAD-PANEL BEGIN` and `//SQUAD-PANEL END` is written; bytes outside it (for example `//SQSTAT DELIMETER`) are preserved.
- A 5-minute sweep detects drift, publishes `state='drift'` to `admins-cfg:status:<server_id>` and does not overwrite; the operator uses Force-sync. There is no reverse sync from the file into the DB.
- No bridge RPC was added; the existing `file_read` / `file_atomic_write` allowlist covers it.

## Server lifecycle: soft-delete with mandatory backup, restore by re-install plus overlay

- `servers.deleted_at` / `deleted_by_steam_id64` / `deletion_backup_marker_id`; slug uniqueness is the partial index `servers_slug_active_key` (`WHERE deleted_at IS NULL`); active queries filter `deleted_at IS NULL`.
- Backup is mandatory and stored in `config_versions` (message `deletion-backup-marker <iso>`), including `Rcon.cfg` with its real password. A read failure other than bridge `not_found` aborts the delete. Reuse of `config_versions` gives append-only storage, blame and history for free.
- After the backup, container removal, `directory_delete` of `configs/{uuid}` and `saved/{uuid}`, and UFW cleanup are best-effort: each result is reported in the response and audit context, and the soft delete commits regardless.
- `directory_delete` is allowlisted to exactly `${PANEL_CONFIGS_ROOT}/{uuid}`, `${PANEL_SAVED_ROOT}/{uuid}` and `/run/squad-panel/rnsquadjs/{uuid}`; it is idempotent.
- Restore mints a new server (new UUIDv7, fresh RCON password), the caller runs the normal install, then `POST /api/v1/servers/:newId/restore-configs` overlays the backup (skipping `Rcon.cfg` and `License.cfg`) as new `config_versions` rows.
- Live status travels over one WebSocket (`/api/v1/ws/live`) with Redis pub/sub fan-out, not per-feature polling, SSE or several sockets: one place detects a lost connection, and replicas scale without coordination. `bridge.connection` is emitted by the API's 5 s bridge heartbeat on edge transitions because the bridge has no event channel. Details: [live-bus](../components/live-bus/README.md).

## RBAC: one role per player, registry objects, no multi-tenancy

`players.role_id` is a nullable single FK (NULL means no panel access). Permissions are the in-code registry `PERMISSIONS` in `packages/shared-config/src/permissions.ts` (adding one is a one-line append, no migration). Organizations, role server scopes and clearance levels were dropped. Roles are seeded by SQL migrations. `claimFirstOwner()` (`apps/api/src/lib/first-owner.ts`) gives the Owner role to the first Steam login using `panel_meta.first_owner_claimed` and an advisory lock. `loadUserPermissions` caches a player's context in a process-local map (30 s TTL, point-invalidated on role mutations); `worker-role-expirer` runs in another process, so its changes reach the API within the TTL, but session and API-token revocation never wait on the cache. Horizontal API scaling would need a pub/sub invalidation layer. See [rbac](rbac.md).

## API tokens: Bearer, scopes are a subset of the owner's permissions

Tokens are `sqp_<uuidv7>_<24-byte base64url>`, stored as sha256 only (24 bytes of entropy, so no slow hash is needed), managed cookie-only at `/api/v1/me/tokens`, soft-revoked via `revoked_at`, no expiry, 25 active per user. Effective permissions on each request are the owner's current permission context intersected with the token scopes (`narrowToTokenScopes`, `apps/api/src/lib/rbac.ts`), so a role change shrinks tokens immediately and a token stops authenticating once its owner loses `panel_access`. Soft revoke keeps `audit_log.actor_token_id` valid.

## Observability: two capped Redis Streams and a pino sink

- `panel:logs` (`MAXLEN ~ 100000`): every pino line of api, workers and bridge events, packed with single-letter field names; the stream-id millisecond prefix is the timestamp. Codec: `packages/shared-config/src/log-stream.ts`, sink: `log-stream-sink.ts`.
- `host:metrics` (`MAXLEN ~ 5760`, 24 h at one sample per 15 s): packed 8-int tuples written by `worker-metrics-sampler` (`metrics-pack.ts`).
- Diagnostic and ephemeral by design; `audit_log` in Postgres stays the durable record. No Prometheus or Grafana. The web client cannot import the shared-config barrel (it pulls `node:stream`), so the metrics unpack math is duplicated in the modal.

## One Docker container per Squad server

Each server is a `squad-server:latest` container (`--network host`, uid 1001, shared read-only `squad-depot` volume populated by `depot_update`). The bridge takes structured parameters only, with a two-entry image allowlist and no passthrough to `steamcmd`, `apt` or `systemctl`. Host provisioning lives in `infrastructure/operations/install-host-bridge.sh`. NAT networking was rejected because Squad's EOS handshake misbehaves behind it.

## Steam-only login; identity anchor is `players.steam_id64`

Steam OpenID 2.0 is the only login (Discord OAuth is a second provider for linked identity). Sessions, audit and roles hang off `players.steam_id64`; there is no separate users table. The first owner is claimed once, serialised by `pg_advisory_xact_lock(hashtext('first_owner'))`, with the DB flag and the bridge-managed sentinel `/var/lib/squad-panel/.first-owner-claimed` so it survives a database restore. Sessions slide with a 6 h TTL and a 60 s touch throttle. `STEAM_API_KEY` is optional. `audit_log` has a discriminated actor (`steam` or `system`) plus `actor_token_id`. OpenID cannot be exercised end to end in tests; e2e tests supply `PANEL_TEST_COOKIE` ([testing](../development/testing.md)).

## RNSquadJS sidecar for log-derived events; worker-rcon stays

An optional per-server RNSquadJS container (upstream pinned by SHA in `infrastructure/docker/rnsquadjs.Dockerfile`, our `panelBridge` plugin registered through `infrastructure/docker/rnsquadjs/upstream.patch`) publishes log-derived events to `events:server:{id}`. Cut-over is per server via the Redis set `rnsquadjs:cutover-servers`; `worker-log-ingest` skips members. A shadow mode (`events:server:{id}:shadow`) runs with an event-parity gate before cut-over; rollback is `POST /api/v1/servers/:id/rnsquadjs {mode:'shadow'}`. `worker-rcon` is not replaced (A2S, tickrate, lag spikes, `rcon:status:changed`); the sidecar writes only `rnsquadjs:status:{id}[:shadow]` and `worker:heartbeat:rnsquadjs:{id}`. The sidecar is launched only through the dedicated bridge RPC `container_run_rnsquadjs` (fd-anchored directory creation, env-key allowlist, fixed mounts). Upstream parses `config.json` keys with `parseInt`, so the single server is keyed `"1"` and the panel server id arrives through `SERVER_ID`. Upgrading moves the pinned SHA, `upstream.patch` and the config rendered by `apps/api/src/lib/rnsquadjs.ts` together; running sidecars keep the old image until recreated, so watch the shadow diff before the next cut-over.
