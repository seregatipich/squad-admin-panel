# `api` — public surface

Routes live in [`apps/api/src/routes/`](../../../apps/api/src/routes/) (registered via `routes/index.ts`). Schemas are Zod; interactive docs are at `/api/docs`. Operations without their own get `tags`, `summary` and a snake-case `operationId` from [`lib/openapi-defaults.ts`](../../../apps/api/src/lib/openapi-defaults.ts).

The complete route list with access rule and audit policy is generated: [route-reference.md](./route-reference.md). The tables below cover only routes whose behaviour, payloads or errors need more than a one-line entry.

## Conventions

- **Authentication**: cookie `__Host-sid` (`Secure; HttpOnly; SameSite=lax; Path=/`), set by `GET /api/v1/auth/steam/callback`. `POST /api/v1/auth/logout` ends the current session; `DELETE /api/v1/me/sessions` ends all of the player's sessions. Programmatic access: `Authorization: Bearer sqp_…` (token from `/api/v1/me/tokens`); the cookie wins when both are present; `/api/v1/me/tokens*` reject Bearer auth.
- **Identity**: `players.steam_id64` (bigint). No email/password accounts.
- **Authorisation**: every authed route declares `config.permissions`. Anonymous → 401, missing permission → 403.
- **Session scope**: a login whose role lacks `panel_access` gets `sessions.scope = 'self_service'`. Such a session is honoured only on routes with `config.selfService: true`; elsewhere [`plugins/auth.ts`](../../../apps/api/src/plugins/auth.ts) drops `req.user`/`req.session` (anonymous → 401). Self-service routes take no player id; the subject is always `req.user.playerId`.
- **Audit**: every mutation declares `config.audit: { action, resource }`; `audit-coverage.test.ts` fails the build otherwise. `audit_log.id` (bigserial) is serialized as a string.
- **Decorations**: [`plugins/types.ts`](../../../apps/api/src/plugins/types.ts) and [`lib/diag.ts`](../../../apps/api/src/lib/diag.ts) hold the Fastify augmentation (`app.db`, `app.redis`, `app.bridge`, `app.makeBridgeClient()` for a per-WebSocket bridge connection, `app.diag`, `request.diag` which injects `requestId`, `request.user`/`session`/`apiTokenId`).
- **Error envelope**: every error is flat JSON `{ "error": "<snake_case_code>", "message"?, … }` with extras (`required_permission`, `current_sha256`, `retry_after_s`, …) beside `error`. [`plugins/error-diag.ts`](../../../apps/api/src/plugins/error-diag.ts) maps framework errors: validation `400 validation_failed` (message names `body/…`, `query/…` or `params/…`), `404 not_found`, `429 rate_limited`, `400 bad_request`, `413 payload_too_large`; an error thrown with a snake_case message answers with it as the code. Any 5xx is `{ error: 'internal_error', request_id }` and never echoes the error text. Clients read `error`, never `message`.

## Authentication and account

| Method | Path | Behaviour |
|---|---|---|
| GET | `/api/v1/auth/steam/login` | Random nonce (16 bytes base64url) in Redis `steam-nonce:{nonce}` (TTL 300 s) and cookie `__Host-steam-nonce`, then redirect to Steam. After the callback the browser lands on `/` (panel session) or `/me` (self-service session). Public. |
| GET | `/api/v1/auth/steam/callback` | Validates cookie↔query nonce, single-use Redis nonce, `return_to` host-binding to `PANEL_PUBLIC_URL` (signed `n` must equal the query nonce, else `400 return_to_mismatch`), Steam `check_authentication`, and the `openid.response_nonce` replay guard (`steam-response-nonce:{nonce}`, TTL 3600 s, NX). Then upserts `players`, runs `claimFirstOwner`, issues `__Host-sid`, and redirects to `/` (role with `panel_access`) or `/me` with a `self_service` session; an allow-listed `return_to` overrides the landing page. The query string is kept out of the request log. Public. |
| GET | `/api/v1/auth/discord/login` | Discord link step 1: `state` (16 bytes) in Redis `discord-oauth-state:{state}` (TTL 300 s, bound to the caller's `player_id`) and cookie `__Host-discord-state`, redirect to `discord.com/oauth2/authorize` (`scope=identify`). 503 `oauth_not_configured` without `DISCORD_CLIENT_ID`/`DISCORD_CLIENT_SECRET`. Session. |
| GET | `/api/v1/auth/discord/callback` | Step 2: cookie↔query `state` plus a Redis record owned by the caller (403 `state_mismatch`; missing/expired → 400 `state_expired`; single use). Exchanges the code, reads `users/@me`, inserts `player_discord_links`. 409 `already_linked_self` / `already_linked_other`, 502 `discord_exchange_failed`. Audit `integration.discord.link`, redirect to `/players/{playerId}`. Session. |
| GET | `/api/v1/me` | `{ player_id, steam_id64, canonical_name, avatar_url, permissions, squad_permissions, can_manage_ban_sources, can_manage_clans, can_manage_economy, can_handle_reports, can_manage_media, combat_view, economy_enabled }` (schema in `routes/auth.ts`). `economy_enabled` is cached in-process for 5 s (`lib/economy-settings.ts`), invalidated by `PUT /api/v1/settings/economy`. The `can_*`/`combat_view` booleans are role flags without a catalogue key. |
| GET | `/api/v1/me/names` | `{ canonical_name, persona_name, history[] }` from `player_name_history`, newest first, capped at 50. Separate from `/me`, which the nav fetches on every page. Panel-only. |
| GET | `/api/v1/me/sessions` | Own unexpired sessions; the current one (`current: true`) first, rest by `last_activity_at` desc. `DELETE …/sessions/:id` revokes one (404 for a foreign id). |
| GET/POST | `/api/v1/me/tokens` | List: active tokens plus the 50 most recently revoked; never plaintext or hash. Create (needs `api_token:create`) `{ name (1..100), scopes[] }`: `scopes` must be ⊆ caller's permissions (422 `invalid_scopes`), max 25 active tokens (409 `too_many_active_tokens`, enforced under a per-player advisory lock). Returns `plaintext: 'sqp_<uuid>_<random>'` **once**. |
| DELETE | `/api/v1/me/tokens/:id` | Soft-revoke (`revoked_at`); idempotent (`already_revoked: true`); 404 for a foreign token. |

## VIP self-service

[`routes/vip-subscriptions.ts`](../../../apps/api/src/routes/vip-subscriptions.ts). All `/me/*` routes below set `config.selfService: true` (the only surface a session without `panel_access` reaches). Currency is internal ECON bonus points; there is no payment provider.

| Method | Path | Behaviour |
|---|---|---|
| GET | `/api/v1/me/tiers` | Purchasable tiers: active, priced, with `default_days`, whose role neither opens the panel nor is a system role. |
| GET | `/api/v1/me/bonus-balance`, `/me/bonus-transactions`, `/me/subscriptions` | Own balance (`role_id`, `role_expires_at`), cursor-paginated ledger (`limit`, `before`), subscriptions with `tier_name`. |
| POST | `/api/v1/me/purchases` | `{ tier_id }`: charges the price, grants the timed role (extending from the later of now and current expiry), enqueues the Admins.cfg sync. 409 `insufficient_balance` / `role_conflict` / `role_permanent` / `tier_not_purchasable` / `economy_disabled`, 403 `role_grants_panel_access`, 404 `tier_not_found`. |
| POST | `/api/v1/me/subscriptions` | `{ tier_id }`: charges the first period, snapshots `price_bonuses`/`renews_every_days`, schedules `next_renewal_at` six hours (`VIP_RENEWAL_LEAD_MS`) before `role_expires_at`. 409 `tier_not_purchasable`, 409 `already_subscribed` (one active per player, partial unique index). |
| DELETE | `/api/v1/me/subscriptions/:id` | Cancel (`status='cancelled'`); the paid period is kept. 404 for a foreign or inactive one. |
| GET/POST | `/api/v1/players/:playerId/subscriptions` | List; admin grant `{ tier_id, renews_every_days?, price_bonuses? }` requires **both** `can_manage_economy` and `can_assign_roles`, and refuses (403 `role_exceeds_actor_permissions` / `cannot_change_own_role` / `target_outranks_actor`) a tier role that exceeds the actor's grants, like `PUT …/players/:playerId/role` and `POST …/bonus-purchases`. |

The spend-and-grant transaction lives in [`packages/db/src/economy/vip-grant.ts`](../../../packages/db/src/economy/vip-grant.ts) (`planVipGrant`/`applyVipGrant`), shared by the privilege shop, these routes and the `role-expirer` renewal tick.

First-time setup: `GET /api/v1/setup/status` → `{ setup_completed, first_owner_claimed }` (public). `POST /api/v1/setup/claim-token` `{ token }` (public, 5/min per IP) checks `PANEL_SETUP_TOKEN` and sets the `__Host-setup-claim` cookie the Steam callback needs to make the first login Owner: 403 `invalid_setup_token`, 503 `setup_token_not_configured`, 410 `first_owner_already_claimed`; audit `setup.claim_token`. `POST /api/v1/setup/complete` `{ organization_name }` is Owner-only: sets `panel_meta.setup_completed`; 410 when already complete.

## RBAC reference

| Method | Path | Behaviour | Permissions |
|---|---|---|---|
| GET | `/api/v1/roles`, `/roles/:id` | Roles with `permissions[]` and `assigned_users_count`, sorted `is_system_role DESC, name ASC`. | `role:view` |
| POST | `/api/v1/roles` | Body in [data-model](data-model.md#createrole-body). 409 `role_name_taken`. 400 when `panel_access` is off but a panel flag is on: `panel_access_required_for_role_management` (`can_assign_roles`/`can_edit_roles`), `panel_access_required_for_view_ips`, or `panel_access_required` (other `can_*`). 403 `role_exceeds_actor_permissions` (`capabilities[]`) when a non-Owner requests a flag, Squad permission or `panel_permissions` key they lack. 400 `panel_permissions_require_explicit_permissions` for keys on a role without `explicit_permissions`. 201. Audit `role.create`. | `role:create` |
| PUT | `/api/v1/roles/:id` | Same flag-dependency 400s, judged on the stored role merged with the request; 403 only for capabilities newly granted. 400 `owner_role_immutable` for Owner; 409 `role_name_taken`; `expected_etag` is required (400 without it); 409 `role_changed` on a stale one. Invalidates the permission cache for role carriers. `explicit_permissions` / `panel_permissions` as on create. Audit `role.update` with `before`/`after`. | `role:edit` |
| DELETE | `/api/v1/roles/:id` | Cascades `players.role_id` to NULL; 400 `owner_role_immutable`. Audit `role.delete`. | `role:delete` |
| GET | `/api/v1/users` | Players with a non-NULL `role_id`, `last_seen_at DESC, id DESC`, keyset-paginated (`limit` default 200, max 500, `cursor`; next cursor in `X-Next-Cursor`, body stays a bare array; bad cursor → 400 `invalid_cursor`). Includes `discord_linked` (boolean; the raw `discord_user_id` never appears). `assigned_at`/`assigned_by` are always NULL. | `user:view` |

## Servers

| Method | Path | Behaviour | Permissions |
|---|---|---|---|
| GET | `/api/v1/servers` | List with per-server `rcon_state` / `player_count` / `last_poll_at` from Redis. | `server:view` |
| POST | `/api/v1/servers` | Creates a `pending` row, allocates ports, generates and encrypts the RCON password. 409 `port_conflict` (port used by another container server), 409 `slug_in_use`. | `server:create` |
| POST | `/api/v1/servers/external` | Registers a server the panel does not host (`runtime='external'`): `{ display_name, slug, description?, rcon_host, rcon_port, rcon_password, query_port, game_port?=7787, max_players?=100 }`. Stores the password encrypted with `rcon_host` pinned, creates the row already `running` (no lifecycle; worker-rcon polls it), no bridge call, no port-collision check. `rcon_host` must be remote: loopback/unspecified/link-local literals (incl. IPv4-mapped), `localhost`, `*.docker.internal`, `*.containers.internal`, single-label names and numeric forms (`127.1`) → 400; the password must not contain CR/LF/NUL (`rconHostString`/`rconPasswordString` in `@squad/shared-types`). Audit `server.create_external`. 201 `{ id, status:'running', runtime:'external' }`. | `server:install` |
| PUT | `/api/v1/servers/:id/external-connection` | Repoint an external server (any of `rcon_host`, `rcon_port`, `rcon_password`, `query_port`, `game_port`, `max_players`; omitted password keeps the secret; same host/password rules). worker-rcon swaps the supervisor on its next reconcile (≤15 s). 409 `not_external_server` for a hosted row. Never returns the password. | `server:edit_settings` |
| GET/PUT/DELETE | `/api/v1/servers/:id/log-source` | Remote `SquadGame.log` source of an external server. GET: `{ configured:false, status:null }` until set, then `{ configured, kind:'ssh', ssh_host, ssh_port, ssh_user, log_path, enabled, public_key, host_key_fingerprint, key_version, updated_at, status }` where `status` is worker-log-ingest's `log-source:status:<id>` (`state: connecting\|connected\|error`, `lines`, `last_line_at`, `error`) or null. PUT `{ ssh_host, ssh_port?=22, ssh_user, log_path, enabled?=true, regenerate_key?=false }`: `log_path` absolute, `[A-Za-z0-9._/-]`, no `..` (it lands in `tail -F`); first PUT or `regenerate_key` generates an RSA-3072 pair, stores the private key encrypted with `APP_ENCRYPTION_KEY`, returns the `authorized_keys` line as `public_key` (`key_version` increments); a changed host/port clears `host_key_fingerprint` (trust on first use). DELETE: 404 `log_source_not_configured`. 409 `not_external_server` on hosted rows. | `server:view` / `server:edit_settings` |
| GET | `/api/v1/servers/:id/roster` | Live roster. `players[]` from `rcon:roster:{id}` (resolved to `player_id` by EOS id, then SteamID64); `teams[]`/`squads[]` from `rcon:squads:{id}` (expires 90 s after the last good poll; both `[]` when missing); each player has `squad_crown` (`null` or `{ color:'grey'\|'red', squads[] }` from the `rcon:squad-crowns:{id}` hash, matched by `eos_id`); `team_factions[]` from the open match (`matches.ended_at IS NULL`; empty when none). Before the first poll: `{ polled_at: null, players: [], teams: [], squads: [], team_factions: [] }`. | `server:view` |
| GET | `/api/v1/servers/:id` | Detail: settings, RCON status, container inspect+stats, host info. External: `container` is `null`, `host.address` is the RCON host, `connection: { rcon_host, rcon_port }` set. | `server:view` |
| DELETE | `/api/v1/servers/:id` | Soft-delete + backup, see [flows](flows.md#server-soft-delete--backup). Response `{ ok, backup_marker_id, files_backed_up, files_attempted, container_removed, configs_dir_removed, saved_dir_removed, ufw_rules_removed, errors[] }`. 500 `delete_failed` when phase 1 backs up nothing; 404 when already deleted. Emits `server.deleted`. | `server:delete` |
| POST | `/api/v1/servers/:id/start` | Replaces a stopped container (`container_rm` if present) with a fresh `container_run` from current `server_settings` (ports, players, tickrate, multihome, memory/PID limits), so changed settings apply. 409 `depot_update_in_progress` while the `depot:updating` lock is held (every container mounts the depot volume). 400 `server_not_installed` without settings or for a `pending`/`failed` server with no `container_id`. | `server:start` |
| POST | `/api/v1/servers/:id/stop` | Sets `status='stopping'` and emits `server.status` **before** the RCON sequence (a crash mid-stop leaves a state the reconciler can resolve), then worker-rcon `AdminBroadcast` (direct RCON only if the command was not accepted) → 15 s wait → `AdminEndMatch` → `container_stop` (60 s grace). | `server:stop` |
| POST | `/api/v1/servers/:id/restart` | `container_stop`, then a fresh `container_run` as in `start`; a stop that leaves the container running → 502 `container_stop_failed` with no start. 400 `server_not_installed`; 409 `depot_update_in_progress`. | `server:restart` |
| POST | `/api/v1/servers/:id/update` | SteamCMD depot update for a `stopped`/`ready` server (409 `server_must_be_stopped`). Shares the `depot:updating` lock and `depot:progress` stream with `POST /api/v1/depot/update` (409 `depot_update_in_progress` if held). The depot is one volume in every container, so also 409 `{ error:'servers_running', server_ids }` while any other non-deleted container server is `installing`/`starting`/`running`/`stopping` (checked after taking the lock, which it then releases). Returns `{ status:'started', server_id, started_at }`; non-zero SteamCMD exit is recorded as `depot:last_update` `failed` and a `final:'error'` frame. `server:update` is marked dangerous. | `server:update` |
| POST | `/api/v1/servers/:id/reconcile` | One `container_inspect`, maps the state, updates `servers.status` if changed, emits `server.status`. Returns `{ inspected_state, inspected_running, previous_status, new_status, changed }`. 502 `bridge_unavailable` on bridge failure; 404 for unknown/deleted. Audit `server.reconcile`. | `server:view` |
| GET | `/api/v1/servers/:id/rnsquadjs` | Sidecar status `{ server_id, mode: 'production'\|'shadow'\|'legacy', cutover, status: { state, last_change } \| null }`. `cutover` is `SISMEMBER rnsquadjs:cutover-servers` and decides `mode`; otherwise `shadow` if the `:shadow` heartbeat is live, else `legacy`. `status` reads `rnsquadjs:status:{id}` (production) and `…:shadow`, both `SET … EX 300`, rewritten every 10 s; `null` after 5 min without a heartbeat is a normal state. | `server:view` |
| POST | `/api/v1/servers/:id/rnsquadjs` | Cutover/rollback `{ mode: 'production'\|'shadow' }`. `production` claims the `rnsquadjs:cutover:pending` hash field (HSETNX), SADDs the cutover set, returns 202 `switching`, and after one worker-log-ingest reconcile tick (16 s) writes the sidecar config and relaunches, re-checking membership around the wait so a concurrent rollback wins. A repeat while pending → 202 `switching` without a second task; already in the set → 200 `active`. On startup the API finishes pending cutovers. `shadow` stands the shadow sidecar up **before** SREM. Audit `server.rnsquadjs.cutover`. | `server:stop` |

**External servers.** Every container/config/host-bridge route answers **409 `external_server`** for a `runtime='external'` row before any bridge call: `start`, `stop`, `restart`, `force-stop`, `install` (+ progress/ws), `update`, `reconcile`, everything under `/configs`, `/metrics`, `/logs/files`, `/rnsquadjs`, and port changes via `PUT /settings` (other settings still save). RCON-driven routes (players, roster, map, messaging, moderation, seed call, scheduled tasks) work unchanged. `DELETE` soft-deletes without backup (`files_attempted: 0`) or bridge call. The reconciler ignores external rows.

## Server archive (soft-deleted servers)

[`routes/server-archive.ts`](../../../apps/api/src/routes/server-archive.ts). Active-server routes filter `deleted_at IS NULL`, so a soft-deleted server is 404 there.

| Method | Path | Behaviour | Permissions |
|---|---|---|---|
| GET | `/api/v1/servers/archive` | `{ items[], total }`, `deleted_at DESC`. | `server:view` |
| GET | `/api/v1/servers/archive/:id` | `{ server, settings, backups[] }`; `backups` is the latest `config_versions` row per filename with `message LIKE 'deletion-backup-marker%'`. 404 if not soft-deleted. | `server:view` |
| GET | `/api/v1/servers/archive/:id/configs/:filename` | Latest backup of one cfg: `{ id, filename, content, sha256_hex, created_at, message }`; 404 if none. | `config:view` |
| POST | `/api/v1/servers/archive/:id/restore` | Creates a NEW `pending` server (UUIDv7) from the archive metadata. Body `{ slug (^[a-z0-9-]+$, 1-64), display_name? }`; optional `game_port`/`query_port`/`beacon_port`/`rcon_port` override archived ports (409 `duplicate_ports`, 409 `port_conflict`, same check as create). 409 `slug_in_use` (partial unique index `servers_slug_active_key`). Audit `server.restore`; emits `server.restored`; 201 `{ id, archive_id, slug, display_name, status:'pending', next_steps[] }`. **Does not install or copy configs**: continue with `POST :newId/install`, then `restore-configs`, then `start`. | `server:install` |
| POST | `/api/v1/servers/:id/restore-configs` | `{ from_archive_id }`: overlays the archive's backup configs onto a freshly installed server. Skips `Rcon.cfg` (keeps the new password) and `License.cfg` (rendered by `syncLicenseCfg` from `server_credentials`); `fileAtomicWrite`s each file and inserts a `config_versions` row (`message = "restored from server <archiveId> backup <iso>"`). Returns `{ ok, archive_server_id, files_restored, files_skipped[], files_missing[], config_version_ids[], errors[] }`. 404 `not_found` (new server) / `archive_not_found`. Audit `server.restore_configs`. | `config:edit` |

## Server install

| Method | Path | Behaviour | Permissions |
|---|---|---|---|
| POST | `/api/v1/servers/:id/install` | Starts the async pipeline (depot → seedConfigs → ufw → container_run), returns `{ status:'installing', server_id }`. One conditional `UPDATE … WHERE status IN ('pending','failed')` claims the server before the response: 409 `install_in_progress` if `installing`, 409 `{ error:'server_not_installable', status }` otherwise (an installed server is never re-seeded). The pipeline refreshes `updated_at` every minute (spares the 30-min stale-install watchdog). A new attempt clears the previous progress buffer. 409 `depot_update_in_progress` while the lock is held; the pipeline re-checks it right before `container_run` and fails the install (server → `failed`) if an update took it. | `server:install` |
| GET | `/api/v1/servers/:id/install/progress` | Snapshot of the in-memory buffer (`app.installProgress`). | `server:view` |
| WS | `/api/v1/servers/:id/install/ws` | Replays the buffer, then streams `{ts, step, message}` until `done`/`error`; if the buffer already ends in `done`/`error` it sends `{done:true, final}` and closes. | `server:view` |

## Server configs

| Method | Path | Behaviour | Permissions |
|---|---|---|---|
| GET | `/api/v1/servers/:id/configs` | The 19 allowed cfg files: `{name, size, sha256, behavior, exists, unreadable}`; `behavior` is `hot_reload`/`rotation`/`requires_restart`. `exists:false` with `unreadable:false` means the file is not on disk; `unreadable:true` means the bridge read failed for another reason (outage, EACCES), so the file may exist. | `config:view` |
| GET | `…/configs/:name` | Tip content, sha256, behavior. Secrets are masked `********`: `Password=` in `Rcon.cfg` (sha256 still describes the disk bytes) and `LicenseKey=` in `License.cfg` (re-rendered from `server_credentials`). 404 `{error:'file_not_found'}` only when the file is not on disk; any other bridge failure is 502 `{error:'bridge_read_failed'}` (`POST …/drift/accept` answers the same way). | `config:view` |
| PUT | `…/configs/:name` | Body `{ content, message?, base_sha256? }`. Atomic write + `config_versions` row; unchanged sha short-circuits. `base_sha256` mismatch → 409 `{ error:'stale_base', current_sha256 }` (checked inside the per-file write lock; `POST …/drift/accept` uses the same guard). RCON reload only for `hot_reload` files; result in `reload: { applied, via?, reason? }`. A `Password=********` line in `Rcon.cfg` is written with the real password (disk, else `server_credentials`; 422 `rcon_password_unavailable` if neither). Audit `config.write` (sha only). Details: [flows](flows.md#config-edit-put-apiv1serversidconfigsname). | `config:edit` |
| GET | `…/configs/:name/history` | Versions newest first: `{id, sha256, parent_version_id, author_player_id, author_canonical_name, author_ip, message, created_at, size}` (`limit` ≤500). `author_canonical_name` is the player's name, or the author label (`system`) for writes the panel made itself; `author_ip` is `null` without `player:view_ips`. | `config:view` |
| GET | `…/configs/:name/versions/:vid` | One past version; `Rcon.cfg`/`License.cfg` secrets masked, including old rows. | `config:view` |
| GET | `…/configs/:name/blame` | Tip with per-line attribution (same masking). Diffs at most the 200 newest versions (by `created_at`, then `id`); older lines are attributed to the oldest version with `truncated: true`. Redis cache `config-blame:v3:{tip_id}` (TTL 24 h; invalidates itself because the tip id changes). | `config:view` |
| POST | `…/configs/:name/restore/:vid` | Creates a NEW version with the old content `{ message? }`. Before any panel write replaces on-disk bytes that no `config_versions` row holds (hand edits, lines the game appended), those bytes are appended first as a `system` version (`snapshot of out-of-band disk content before overwrite`), so restore, `drift/revert`, `reset-default`, the editor `PUT` and the unban never destroy unrecorded content; on a drifted disk `drift/revert` therefore appends a version and answers `unchanged:false`. `restore`, `drift/revert` and `reset-default` of `Bans.cfg` (written by the game on every `AdminBan`) answer 409 `{error:'game_written_file'}` and change nothing; `drift/accept` and the editor `PUT` with `base_sha256` stay available, bans are removed line by line through the unban path. For `Rcon.cfg` the masked password is filled with the one that reproduces the stored sha256 (`server_credentials` first, then disk), else the `server_credentials` copy; `POST …/drift/revert` resolves the tip the same way. | `config:rollback` |

## Server logs

| Method | Path | Behaviour | Permissions |
|---|---|---|---|
| WS | `/api/v1/servers/:id/logs/ws` | Live `docker logs -f` over a dedicated bridge connection; `?lines=<N≤5000>` backfill (default 200); 20 s heartbeat frame. Carries the same lines (IPs included) as `SquadGame.log`, hence the same permission. At most 4 sockets per caller and 32 per process; beyond that `{error:'too_many_streams'}` and close 1013. | `server:download_logs` |
| GET | `…/logs/files` | `bridge.squad_log_list` of `SquadGame*.log` under `<saved>/<id>/Logs`: `{ files: [{ name, size, mtime, is_live }] }`. | `server:download_logs` |
| GET | `…/logs/files/:name/download` | Streams the file by piping `bridge.file_read_stream` chunks to the reply (never buffered whole; the bridge connection is paused until the reply drains, an aborted download cancels the bridge read). `:name` must match `SquadGame*.log` (else 400). | `server:download_logs` |

## Server scheduled tasks

Definitions are run by `worker-scheduler`; these routes manage definitions and show run history. A task fires on a one-off `scheduled_at` or a recurring 5-field UTC cron `recurrence`. Reads need panel access; mutations are gated per `task_type`: `restart` → `server:restart`; `broadcast` → Squad `chat` **and** `role:edit`. `task_type` is `restart` or `broadcast`: the map rotation is edited only as `LayerRotation.cfg` ([ADR](../../architecture/decisions.md#map-rotation-is-edited-only-as-a-config-file)), so `set_next_layer` / `change_layer` are refused with 400, and rows of those types left from before are neither listed (tasks or history) nor editable (404).

| Method | Path | Behaviour |
|---|---|---|
| GET | `/api/v1/servers/:id/scheduled-tasks`, `…/history` | Tasks (newest first) with per-type `capabilities`; runs (`from`, `to`, `limit` ≤500). |
| POST | `/api/v1/servers/:id/scheduled-tasks` | `{ name, task_type, params?, scheduled_at?, recurrence?, enabled?, server_ids? }`. `broadcast` params take `message` OR `messages[1..10]` (rotation, ≤300 chars each) with optional `template_ids`; `{server}` may stay in the text (the scheduler fills it per target at send time), any other template token such as `{player}` → 400 `unresolved_template_token`, and a stored text that still carries one at send time fails the run instead of being broadcast. `server_ids` (≤50) fans out one row per unique target in one transaction (response adds `also_created[]`; one audit row; unknown target 404 rolls back). A recurring `broadcast` more often than every 5 min → 400 `interval_too_short`; a one-off `scheduled_at` >60 s in the past → 400 `schedule_in_past`. Audit `server.scheduled_task.create`. |
| PATCH/DELETE | `/api/v1/servers/:id/scheduled-tasks/:taskId` | PATCH updates `name`/`params`/`scheduled_at`/`recurrence`/`enabled`. Re-timing or re-enabling a recurring task moves `last_executed_at` (the scheduler cursor) to the current minute so missed occurrences are not replayed; re-timing a one-off clears it so it fires again. The 5-minute floor and `schedule_in_past` are re-checked. DELETE cascades run history. Audit `server.scheduled_task.update`/`delete`. |

## Direct player message

`POST /api/v1/servers/:id/players/:playerId/message` (Squad `chat`): one `AdminWarn <target> <message>` through the worker-rcon queue. The addressee comes from the `players` row (EOS id, else SteamID64). Body `{ message (2..300 after trim), log_to_card? (default false) }`; 300 is the worker's `BROADCAST_MAX_CHARS`. A `message` that still contains a `{player}` or `{server}` template token is refused with 400 `unresolved_template_token` before any RCON call; the same check guards the broadcast and squad-message routes and the `reason` of `POST /api/v1/moderation-actions/bulk`. `log_to_card: true` also writes a `chat_messages` row keyed on the addressee (`scope:'direct'`, `source:'panel'`) so it shows in the player card. Errors: 403 `{error:'forbidden', required:'chat'}`, 404 `player_not_found` / `player_not_addressable`, 502 `{error:'message_failed', reason, detail}` when the worker is not connected (nothing stored). Success `{ ok:true, request_id, response }`. Audit `server.player_message`.

## Unban (revert) and `Bans.cfg`

`POST /api/v1/moderation-actions/:id/revert` (`mod:unban` plus Squad `ban`) is the one unban path (`unbanPlayerOnServer`, `routes/moderation-actions.ts`). It removes the player's `Banned:<id>:<expiry>` lines from the panel-hosted server's `Bans.cfg` and marks the ban rows reverted. The player's SteamID64 **and** EOS id are both matched (the panel bans by EOS id first, so the game's own line is `N/A Banned:<EOS>:<unix> //reason`); a line is matched case-insensitively and every matching line is removed, whether the player was banned once or several times. Rule bans (`name_ban`, `ip_ban`) never wrote a file line and are reverted in the ledger alone.

The line grammar (SteamID64 or EOS id, optional admin prefix or `N/A`, optional `Banned:`, the bare `<id>:<unix>` form, `0` = permanent) is `parseBanLine` in `packages/shared-config/src/bans-cfg.ts`, shared with ban-sync and the public ban list.

A ban that is **in force** (permanent, or temporary and not yet expired; the expiry is `context.expires_at`, else `ban_length` plus the row's creation time) must leave a trace in the file:

- On a panel-hosted server with no line for any of the player's ids, the route answers 409 `{error:'ban_line_not_found'}` and changes neither the file nor the ledger: the ban may be held elsewhere (remote list, another tool) or never have reached the file.
- An **external** server's `Bans.cfg` is not reachable from the panel, so the route answers 409 `{error:'external_server_unban_unsupported'}` (also for soft-deleted external servers) and the UI tells the operator to remove the player's line from `Bans.cfg` on the server itself.

The body field `acknowledge_ledger_only: true` (with the usual `reason`) is the one audited escape hatch for both cases: the operator attests the line is gone or lives elsewhere, and only the ledger is reverted. The `unban` row records `ledger_only_reason: 'acknowledged'` and `ledger_only_ack_by`; the response carries `ledger_only_reason`. A ban that has already expired is reverted in the ledger without the field (`ledger_only_reason: 'expired'`). Other errors: 409 `already_reverted`/`bans_cfg_conflict`, 502 `bans_cfg_unavailable`.

## Game replies (all RCON-backed routes)

worker-rcon reports `ok:true` for any reply the socket delivered, and the game answers a failed admin command with plain text on that same channel. `sendRconCommandViaWorker` therefore classifies the reply (`classifyRconReply`, `@squad/shared-types`): a known failure text (`Unable to find player…`, `Could not find player…`, `Player Id is incorrect`, `Indexed Squad not found`, `Unable to parse argument…` / `Missing argument…`, `… is not a valid admin command`, each anchored to the start of a line so an echoed player name or message cannot flip it) makes the outcome `{ ok:false, reason:'game_rejected', code, detail:<reply> }`. Every route that already treats a non-`ok` outcome as failure (kick, warn and ban, bulk actions, broadcast, player and squad messages, map change / next map / end match, server stop, report notices, config reload) now answers 502 with `reason:'game_rejected'` and writes no ledger row, `chat_messages` row, `next_layer` patch, `applied: true` or `notified: true`. The live squad actions keep reading the text themselves. A reply that is no known rejection is `unknown`, not proof of success (no success wording of the mutating commands has been observed): `moderation_actions.context` records `reply_verdict` and a capped `rcon_reply`, and the audit snapshots of broadcast, player message and the map routes carry `reply_verdict`. Failures that carry no reply say whether the game can have seen the command: `stage:'not_sent'` (`stale`, `expired`, `rcon not connected`, invalid request) or `'indeterminate'` (`timeout`, socket closed). `moderation_actions.context.kick_enqueued` of a bulk rule ban is `true` only when the kick got an answer; `kick_outcome` says which.

## Squad actions

Three operator actions on the live roster, all through the worker-rcon queue and all gated by the Squad `forceteamchange` permission (API tokens do not delegate it, so they cannot call these). Each acts on the roster / squads snapshot in Redis (`rcon:roster:{id}`, `rcon:squads:{id}`), which must be at most 10 s old (`SQUAD_ACTION_SNAPSHOT_MAX_AGE_MS`); an older snapshot answers 409 `roster_stale` / `squads_stale` and nothing is sent. The client names what the operator saw and the API refuses with 409 when the live state differs, so a stale card cannot hit another player or squad.

| Route | Body | Command | Refusals |
|---|---|---|---|
| `POST /api/v1/servers/:serverId/players/:eosId/team-change` | `{ from_team_id: 1\|2 }` | `AdminForceTeamChangeById <rcon_id>` | 404 `player_not_in_roster`; 409 `team_changed` `{current_team_id}`; 409 `team_change_in_progress` |
| `POST /api/v1/servers/:serverId/players/:eosId/remove-from-squad` | `{ from_team_id, from_squad_id }` | `AdminRemovePlayerFromSquadById <rcon_id>` | 404 `player_not_in_roster`; 409 `squad_changed` `{current_team_id, current_squad_id}` |
| `POST /api/v1/servers/:serverId/squads/:teamId/:squadId/disband` | `{ expected_name, expected_creator_eos_id }` | `AdminDisbandSquad <team> <squad>` | 404 `squad_not_found`; 409 `squad_changed` `{current_name, current_creator_eos_id}` |

`AdminForceTeamChangeById` "changes a player's team" and takes no target team, so the panel treats it as a flip (that a repeat moves the player back is assumed from the signature, not yet confirmed on a test server) and `team-change` also takes a 5 s Redis lock per player (`SET NX PX`): a double click or a second operator inside the roster refresh window gets 409 `team_change_in_progress` instead of flipping the player back. The lock is released only when the worker was provably not reached.

The game answers with text and worker-rcon reports `ok:true` whenever the socket delivered it, so the API reads the reply: `Indexed Squad not found`, `Unable to find player…`, `Player Id is incorrect` and `Could not find player…` answer 409 `{error:'game_rejected', code:'squad_not_found'|'player_not_found'}`; an argument-format error or an unknown command answers 502 with `code:'bad_arguments'|'unsupported_command'`. Any other reply counts as success. The shared classifier (`classifyRconReply` in `@squad/shared-types`, line-anchored patterns for the game v10.6.2 failure texts) is what every other RCON-backed route uses too, see "Game replies" below. Worker not connected, timed out or refused: 502 `{error:'team_change_failed'|'remove_from_squad_failed'|'squad_disband_failed', reason, detail}`. Success `{ ok:true, request_id, response }`.

Audit: `server.player_team_change`, `server.player_squad_remove` and `server.squad_disband`, each on `server`. `before` keeps the player (EOS id, name, in-game id, team, squad) or the squad (name, size, locked, creator and member list) as the roster showed it, because squad numbers are reused and say nothing later.

`GET /api/v1/servers/:id/roster` squads now carry `creator_eos_id` (nullable) so a client can pass the creator back to `disband`.

## Live event bus

`WS /api/v1/ws/live` (`server:view`): typed `LiveEvent` frames (`server.status`, `server.deleted`, `server.restored`, `rcon.status`, `bridge.connection`). Server pings every 10 s; clients must answer `{"type":"pong"}` within 30 s or the socket closes (4000). The server closes on session revocation (4001) and re-checks session/token and `server:view` about every 30 s (jittered ±20%; 4001/4003). High-volume types (`chat.message`, `combat.event`, `rcon.roster`, …) are opt-in via `{"type":"subscribe","events":[…]}`, which also replays the chat/combat tail. Wire formats: [live-bus](../live-bus/README.md).

## Players

| Method | Path | Behaviour | Permissions |
|---|---|---|---|
| GET | `/api/v1/players` | `?limit=` (1–500, default 200), `?offset=`; `total` counts all matches. `?sort=` `nickname`\|`last_seen` (default)\|`created`\|`total_time`; `?dir=` `asc`\|`desc` (default); `players.id` asc tiebreak. `?filter=new` = `first_seen_at >= now() - 7 days` (DB clock), composes with `?q=`. Unknown `sort`/`dir`/`filter` → 400. `?q=` is normalized with `normalizePlayerName` (clan tags stripped) and substring-matched against `canonical_name_normalized` and `player_name_history.name_normalized` (`pg_trgm` GIN indexes; `%`/`_` literal), or exactly against `steam_id64` (digits only, as bigint) / `eos_id`. | `player:view` |
| GET | `/api/v1/players/:steamId` | Detail with name history; IP history only with `player:view_ips` (else empty + `ips_visible:false`). `player` includes the Steam snapshot (`avatar_url`, `persona_name`, `profile_visibility`, `steam_account_created_at`, `vac_banned`, `vac_ban_count`, `game_ban_count`, `days_since_last_ban`, `owns_squad`, `steam_playtime_minutes`, `steam_checked_at`), null/false/0 until a refresh ran. | `player:view` |
| POST | `/api/v1/players/:playerId/steam-refresh` | On-demand enrichment: `GetPlayerSummaries` + `GetPlayerBans` + `GetOwnedGames` (appid `393380`) through the shared `@squad/steam-api` caches (profile 1 h, bans 6 h, ownership 24 h, shared with `worker-steam-refresh`); all-or-nothing write. 404 `player_not_found`, 409 `no_steam_id`, 503 `steam_api_key_missing` (no outbound request), 502 `steam_api_error`. Audit `player.steam_refresh`. | `player:view` |
| GET | `/api/v1/players/:playerId/external-bans` | External-ban records grouped by source, with active/permanent status. | panel access |
| POST | `/api/v1/players/:playerId/external-bans/:externalBanId/local-ban` | `{ server_id, reason, ban_length }`: `AdminBan` on the server for an active external-ban match; writes moderation history, audit and `moderation.ban`. Mismatched/inactive records and unavailable RCON write nothing; 409 `already_banned_locally`. | panel access + Squad `ban` |
| GET | `/api/v1/players/:playerId/dossier` | One payload: `skill` + `kd_trend` (both over seed-free matches, `matches.is_seed = false`; `kd_trend` is `[{month,kills,deaths}]` from those same matches), `weapons` (top `weaponsLimit`, default 20, max 100) + `weapons_total`, `vehicles` + `vehicle_kills` (≤100 rows, enriched from `vehicle_catalog` through `resolveCatalogAssetId`: the stored engine class name `BP_BMP1_INS` finds `BMP1`, returned as `catalog_asset_id`; ids with no match get `catalog_asset_id:null`, `unlocalized:true` and null names), `kits` from `player_kit_time`. `skill.online_seconds` sums month rows without the `matches_played > 0` filter. Query `from`, `to`, `serverId=<uuid\|all>`, `weaponsLimit`. `serverId` filters only `kits` and `skill`/`kd_trend`; weapon/vehicle tables have no server dimension and are lifetime (`period:"all"`). `damage`/`damage_dealt` are `null`, never 0; no history → 200 with zeros. 404 `player_not_found`; cached 60 s (`x-cache: hit\|miss`). | `combat:view` (own dossier exempt) |
| GET | `/api/v1/players/:playerId/discord` | `{ linked, discord_user_id, discord_username, linked_at }` (all-null if unlinked). The **only** surface serving `discord_user_id`; no `public-*` route may select `player_discord_links` (guarded by `test/security/discord-link-public-leak.test.ts`). | `player:view` |
| DELETE | `/api/v1/players/me/discord/link`, `/players/:playerId/discord/link` | Self unlink (session) and forced unlink (`can_assign_roles` role flag, 403 `forbidden`). 404 `not_linked`. Audit `integration.discord.unlink`. | session / `can_assign_roles` |
| GET/PUT | `/api/v1/players/:steamId/role` | Current role or `{role: null}` (single-role model). PUT `{role_id: uuid \| null}`: 404 `role_not_found`, 409 `cannot_remove_last_owner`; invalidates the permission cache. Audit `player.role.assign`. | `user:view` / `user:manage_roles` |

## Media evidence and video timecodes

Stored files and links live in `media_files`, attached through `media_links` (`routes/media.ts`, `routes/media-links.ts`); `GET /api/v1/players/:playerId/media` returns `{ items: [{ link, media, timecodes }], can_manage_media }`, where `timecodes` is the video's list in offset order (empty for images and links), so the player card needs no request per video.

Timecodes (`routes/media-timecodes.ts`, table `media_timecodes`) mark moments in a stored video: `offset_seconds` (0..86400, at most one decimal) and `note` (trimmed, 1..200 characters). The server does not know a clip's duration; the web player refuses an offset past the end of the clip it loaded.

| Method | Path | Behaviour | Permissions |
|---|---|---|---|
| GET | `/api/v1/media/:id/timecodes` | `{ items: [{ id, media_file_id, offset_seconds, note, created_by_player_id, created_at, can_edit }], can_manage_media }`, ordered by offset. `can_edit` is true for the timecode's author and for a `can_manage_media` holder. | `player:view` |
| POST | `/api/v1/media/:id/timecodes` | `{ offset_seconds, note }` → 201 with the timecode. Audit `media.timecode.create` on `media_timecode`. | `player:view` |
| PATCH | `/api/v1/media/:id/timecodes/:timecodeId` | `{ offset_seconds?, note? }` (at least one) → the updated timecode. Audit `media.timecode.update` (before/after). | `player:view` + author or `can_manage_media` |
| DELETE | `/api/v1/media/:id/timecodes/:timecodeId` | `{ ok: true }`. Audit `media.timecode.delete`. | `player:view` + author or `can_manage_media` |

Errors: 404 `media_not_found` (missing or soft-deleted file), 422 `{ error: 'timecodes_require_video', kind }` for an image or external link, 404 `timecode_not_found` (also for a timecode of another file), 403 `{ error: 'forbidden', required: 'can_manage_media' }`, 400 on a body that fails validation.

The anonymous delegated upload `POST /api/v1/public/media?token=…` accepts an optional multipart field `timecodes` sent before the file: a JSON array of up to 50 `{ offset_seconds, note }`. Malformed → 400 `invalid_timecodes`, non-empty on an image → 422 `timecodes_require_video`; both leave the token unspent. They are stored in the upload's transaction with `created_by_player_id = null`, and the `media.public_upload` audit `context.timecodes` counts them.

## Bulk moderation

`POST /api/v1/moderation-actions/bulk` applies one warn/kick/ban to players picked from the live roster, reusing [`lib/moderation-enforce.ts`](../../../apps/api/src/lib/moderation-enforce.ts) per target.

**Partial failure is normal and non-transactional**: each target's effect leaves the process (an RCON command) and Squad has no inverse, so a rollback would only erase ledger rows and leave players banned with no record. Hence:

- A target's `moderation_actions` row is written right after its RCON command is confirmed.
- A failed target goes into `results[]` and the loop continues; the response stays 200, never a whole-request 502.
- Every row of one request shares a `bulk_group` uuidv7 in `moderation_actions.context` (with `bulk_size`, `bulk_index`) and in the audit `context`.
- 25 s wall-clock budget for the loop (one worker-rcon round trip per target, 4 s default timeout); targets not reached return `bulk_deadline_exceeded` unattempted.

Body: `{ server_id, action_type: 'warn'|'kick'|'ban', player_ids (1..50 uuid, deduplicated), reason (1..300), ban_length? (default '0' = permanent; '<n>' days or '<n><unit>'; a zero amount with a unit such as '0h' is 400), ban_subject? ('account'|'eos'|'steam'|'nick'|'ip', default 'account', ban only), confirm_bulk: true }`. `confirm_bulk` must be literal `true` (server half of the UI's double confirmation). `account`/`eos`/`steam` use `AdminBan` (auto picks EOS, else SteamID64); `nick`/`ip` cannot live in `Bans.cfg`, so they create a `banned_name_rules`/`banned_ip_rules` row plus an immediate `AdminKick`, ledgered as `name_ban`/`ip_ban` ("until nick/IP change", enforced by log-ingest on every connect). Returns `{ bulk_group, action_type, ban_subject, server_id, requested, applied, failed, results: [{ player_id, status, moderation_action_id?, error?, detail? }] }`; `results[].error` is one of `player_not_found`, `target_identity_missing`, `eos_missing`/`steam_missing`, `ip_missing`, `target_offline` (warn/kick and rule bans; `AdminBan` accepts an offline SteamID64), `rcon_failed` (worker outcome in `detail`), `bulk_deadline_exceeded`. Audit `moderation.bulk_action`: one row per target reached via RCON plus one summary row (`target_type='server'`). 404 `server_not_found`. Permissions: panel access plus `mod:warn` / `mod:kick` / `mod:ban_temp` / `mod:ban_perm`, chosen from `action_type`, `ban_subject` and `ban_length` (rule bans only kick, so `mod:ban_temp` gates them).

`GET /api/v1/players/:playerId/moderation-actions` (`player:view`): per-player ledger newest first (`limit` 1..200 default 50, `action_type`, `server_id`, `cursor` = id of the last row, `active_bans=true` = only non-reverted `ban`/`name_ban`/`ip_ban`).

`GET /api/v1/players/:playerId/moderation-summary` (`player:view`): the player-card summary, `{ warn, kick, ban: { total, last_30d }, active_ban: { permanent } | null, last_action: { action_type, reason, created_at } | null }`. Reverted rows and other action types are not counted; `active_ban` follows `loadModerationBanStates` (`apps/api/src/lib/moderation-ban-state.ts`): a non-reverted `ban` whose `context.ban_length` has not run out.

## Banned IP rules

IP counterpart of `banned_name_rules`: active `banned_ip_rules` make worker-log-ingest kick any connector whose `player.connected` IP matches (the `ban_subject='ip'` bans plus operator-managed CIDR blocks). `pattern` is an IPv4/IPv6 literal or CIDR; matching is bigint range math in `shared-config/banned-ips.ts`. Reverting a `name_ban`/`ip_ban` via `/api/v1/moderation-actions/:id/revert` deactivates its rule.

`GET /api/v1/banned-ips?search=&is_active=&page=&page_size=` (panel access; `can_mutate` mirrors the ban permission); `POST` `{ pattern, reason?, is_active? }` → 201 (422 `invalid_pattern`, 409 `rule_already_exists`); `PATCH /:id` `{ reason?, is_active? }` (re-activating a duplicate is 409); `DELETE /:id`. Mutations need Squad `ban`.

## Whitelist applications

Public portal plus panel approval. One **pending** application per SteamID64 (partial unique index). Approval grants the resolved role to the `players` row, time-bounded via `players.role_expires_at` (cleared by `worker-role-expirer`) and fans out to every active server's `Admins.cfg` via the durable outbox.

| Method | Path | Behaviour | Permissions |
|---|---|---|---|
| GET | `/api/v1/public/whitelist/settings` | `{ enabled }`; 60/min. | public |
| POST | `/api/v1/public/whitelist/applications` | For the signed-in Steam account (a `self_service` session suffices): `{ body (1..2000), contact? (≤128), steam_id64? }`, an explicit id must match the session. 401 `steam_login_required`, 403 `steam_id_mismatch`/`steam_account_required`, 404 `applications_disabled`, 409 `application_already_pending`; else 201 `{id, status:'pending'}`. Audit `whitelist.application.create`. 5/hour. | Steam session |
| GET | `/api/v1/whitelist/applications?status=&page=&page_size=`, `…/settings` | Review queue (newest first); `{ enabled, default_days }`. | `whitelist:view` |
| PUT | `/api/v1/whitelist/applications/settings` | `{ enabled, default_days (1..3650 \| null) }` (null = permanent). Audit `whitelist.application.settings.update`. | `whitelist:edit` |
| PATCH | `/api/v1/whitelist/applications/:id` | `{ status:'approved'\|'rejected', review_note?, role_id?, expires_at? }`. Role = `role_id ?? requested_role_id ?? whitelist_role_id`; never grants Owner or demotes an Owner applicant; without `user:manage_roles` only the configured whitelist role and only to an applicant with no other role. Term = `expires_at ?? now+default_days` (null = permanent); status flip, grant and fan-out share one transaction (the loser of two concurrent decisions gets 409). Errors: 404 `application_not_found`/`player_not_found`/`role_not_found`, 409 `application_not_pending`/`whitelist_role_not_configured`/`owner_role_protected`, 400 `role_expiry_must_be_future`, 403 `self_approval_forbidden`/`owner_assignment_forbidden`/`role_assignment_forbidden`. Audit `whitelist.application.review`. | `whitelist:edit` |

### Remote lists (`routes/remote-lists.ts`)

Serves the admin list and the active bans to game servers that list the URL in `RemoteAdminListHosts.cfg` / `RemoteBanListHosts.cfg`, so the panel does not write `Admins.cfg` / `Bans.cfg` for them. `GET /api/v1/public/remote-lists/:file?token=` (`file` is `admins.cfg` or `bans.cfg`) is unauthenticated and gated by a per-kind token stored hashed in `remote_list_tokens`; `GET|POST /api/v1/remote-lists/tokens` and `DELETE /api/v1/remote-lists/tokens/:id` (`config:edit`) manage tokens, the raw token and URL appear only in the create response, and the audit rows never carry them. The web page for them is `/settings/remote-lists`. Formats, cadence and limits: [Remote lists](../../operations/remote-lists.md).

## Audit

`GET /api/v1/audit?page=&page_size=&cursor=` (`audit:view`): newest first (`page_size` default 50, max 200) → `{ items, total, total_is_estimate, page, page_size, next_cursor }`. Two modes: `page` (OFFSET; `(page-1)*page_size` above 100 000 → 400) or `cursor` = a previous `next_cursor` (keyset `id < cursor`, `page` ignored). `total` is exact up to 10 000 rows (`AUDIT_EXACT_COUNT_CAP`), above that the `pg_class.reltuples` estimate (never below the cap) with `total_is_estimate: true`. The count is cached in Redis `audit:list:total` (30 s) together with the newest `audit_log.id` it was counted at and served only while that id is still the newest, so `total` is never stale; `items` are always live; a Redis failure only skips the cache. `actor_ip` is `null` without `player:view_ips`. `GET /api/v1/audit/verify-chain` hashes server-side.

## Host

| Method | Path | Behaviour | Permissions |
|---|---|---|---|
| GET | `/api/v1/host/info`, `/host/metrics` | `bridge.host_info`; live `bridge.host_metrics`. | `host:view` / `host:metrics` |
| GET | `/api/v1/host/metrics/history?seconds=<≤86400>` | 24 h from the `host:metrics` Redis Stream filled by [`worker-metrics-sampler`](../workers/metrics-sampler/README.md): `{ts: number[], v: number[][]}`. | `host:metrics` |
| GET | `/api/v1/host/disk-usage` | `bridge.panel_disk_usage` (bridge-cached 5 min) plus `panel_pct = total_panel_bytes / host_total_bytes * 100` and `other_pct = max(0, host_used_bytes / host_total_bytes * 100 - panel_pct)`, both `0` when `host_total_bytes <= 0`. `?refresh=1` forwards `{ force: true }` (skips the bridge cache and re-runs the probes). No API-side cache, no audit. | `host:view` |
| GET | `/api/v1/host/bridge-status` | Bridge ping with round-trip latency; always 200, `connected: true\|false`. | none |
| POST | `/api/v1/host/restart` | `bridge.host_agent_restart`; post-call EPIPE/ECONNRESET counts as success (the socket dies in the restart). | `host:bridge_control` |

## Depot

| Method | Path | Behaviour | Permissions |
|---|---|---|---|
| POST | `/api/v1/depot/update` | Background `bridge.depot_update`, optionally stopping `server_ids` first and restarting them afterwards (a stopped server is restarted even if the update fails). Sets the `depot:updating` lock; concurrent calls (incl. `POST /servers/:id/update`) return `{status:'already_in_progress'}`. Output goes to the `depot:progress` stream ([`lib/depot-progress.ts`](../../../apps/api/src/lib/depot-progress.ts)). | `server:install` |
| WS | `/api/v1/depot/progress/ws` | Replays the last 500 entries of `depot:progress`, sends `{backfill_complete:true}`, then tails live. A terminal `{done:true, final:'done'\|'error', error?}` frame ends each run; a client connecting between runs gets one synthesized from `depot:last_update`. Consumers must ignore any `done` seen before `backfill_complete` (a previous run replayed as history). Uses its own blocking `XREAD` on a `redis.duplicate()` connection per socket (a blocking command on the shared client would stall every other route); capped at 4 sockets per caller and 32 per process, then `{error:'too_many_streams'}` and close 1013. | `server:view` |

## Connector logs

Every panel component logs to the `panel:logs` Redis Stream through a pino multistream sink ([`log-stream-sink.ts`](../../../packages/shared-config/src/log-stream-sink.ts); codec in [`log-stream.ts`](../../../packages/shared-config/src/log-stream.ts)).

- `GET /api/v1/logs?src=&lvl=&srv=&q=&before=&after=&limit=` (`host:view`): `src` is comma-separated source codes `B/R/L/W/D/I/A/C` (bridge/rcon/log-ingest/worker/depot/install/api/config-sync, from `LOG_SOURCES`), `lvl` minimum level, `srv` server uuid, `q` substring of `msg`, `before`/`after` stream ids, `limit` ≤2000 (default 500). Filters run while scanning chunks until `limit` matches or 20 000 scanned. Returns `{ entries (newest first), newest_scanned_id, oldest_scanned_id }`; a live tail advances `after` to `newest_scanned_id` even when `entries` is empty.
- `GET /api/v1/logs/export` (`host:view` + `host:metrics` + `audit:view` + `server:download_logs`): gzip `text/plain` bundle `panel-logs-<iso>.txt.gz` with sections `BRIDGE`, `RCON server …` × N, `LOG-INGEST server …` × N, `WORKERS`, `DEPOT / INSTALL`, `API`, `HOST METRICS 24h (CSV)`, `AUDIT (last 24h)` (≤50 000 rows, truncation marker), `SQUAD GAME LOGS server …` × N (one-shot `container_logs_follow` tail raced against 1500 ms). Optional `src`, `lvl`, `srv`, `q` as above (`srv` also limits per-server sections). Audit `logs.export`.

## Health and metrics (no auth)

| Path | Behaviour |
|---|---|
| `/health` | Liveness: DB + Redis ping. |
| `/ready` | Readiness: also needs a bridge ping. |
| `/metrics` | Prometheus, labelled by route template (unmatched share `__unmatched__`). **Requires `host:metrics`** and is not routed by Caddy. |
| `/api/v1/health/workers` | Per-worker `worker:heartbeat:{name}` aggregate (`alive`, `age_ms`, `details`). |
| `/api/v1/health/reconciler` | `last_tick_at`, `last_tick_duration_ms`, `last_tick_servers_inspected`, `consecutive_tick_errors`, `stuck_servers[]` (`starting`/`stopping`/`installing` with `updated_at` older than 90 s: `{id, status, updated_at, age_ms}`), `bridge_failures_by_server`, `stale_installs_failed`, `last_tick_budget_exceeded`, and `healthy` (last tick within 12 s, no consecutive errors, no stuck rows). |

## Diagnostic event kinds

All events go to `diag:queue` (batched into `diagnostic_events` by `worker-diag-flush`) with `component='api'` unless noted. Emits are fire-and-forget (`.catch(() => undefined)`), so a Redis outage never propagates into the route, listener or error path. The source files are the contract for ordering and payload shape.

- **Server lifecycle** (carry `serverId`, `actorSteamId64`, `requestId`): `install` ([`routes/server-install.ts`](../../../apps/api/src/routes/server-install.ts)): `server.install.requested` → `depot_seed` → `ufw_rule` (×4) → `container_run` → `verify` → `done`, or `failed` (`payload.stage`, `errorMessage`). `start`/`stop`/`restart` ([`routes/servers/`](../../../apps/api/src/routes/servers/)): `server.<verb>.requested` → `done` / `failed`; stop adds `broadcast`, `end_match`, `container_stop` (RCON sub-steps carry `ok`, `via`, and emit `error` severity on failure while the stop continues) and first sets the fence `stop:requested:{server_id}` (TTL 300 s). `DELETE …/:id`: `server.soft_delete.requested` → `done` (`backup_id`, `files_backed_up`) / `failed`. `POST archive/:id/restore`: `server.restore.requested` (`serverId` = archive id) → `done` (`serverId` = new id, `archive_id`, `new_server_id`).
- **Status reconciler** (`component='reconciler'`, no actor): on a `running → stopped` transition, `container.exited` (fence present: planned stop) or `container.unexpected_exit` (no fence: crash, OOM, manual `docker stop`), payload `{ exit_code, oom_killed, signal, finished_at, started_at }`, severity `info` if `exit_code === 0` else `error`. With the fence, `server.stop.reconciler_confirmed` `{ exit_code }` follows. The fence is not consumed; it expires at TTL 300 s and each `/stop` refreshes it.

### Bridge listener event kinds

`plugins/bridge.ts`, process-global, no `serverId`. `bridge.client.connected` (`info`; first `ping` on a socket; `{rttMs, version, hostname}`); `bridge.client.disconnected` (`error`; only after a `connected`; `{reason}` of `socket-error`, `socket-closed`, `frame-decode-error`, `client-closed`); `bridge.rpc.error` (`warn`; any `ok:false`; `{method, code, message}`); `bridge.rtt.outlier` (`warn`; `ping` with `rttMs > 50`, at most once per 60 s; `RTT_OUTLIER_THRESHOLD_MS`/`RTT_OUTLIER_THROTTLE_MS`). Client events: [bridge-client](../bridge-client/api.md#events).

### Other listeners (no `serverId`)

- Connectors: `redis.ping.fail` (`error`, first ioredis `error` of an outage), `redis.reconnect.attempt` (`warn`, first `reconnecting`; `{delayMs}`), `redis.reconnect.success` (`info`, `ready` after an `error`; clean startup is silent), `pg.ping.fail` (`error`, every failed 30 s `SELECT 1` in `plugins/db-health.ts`), `pg.ping.ok` (`info`, first success after a failure). The redis plugin registers before diag, so it uses `app.diag?.emit`.
- Heartbeat-watch: `worker.heartbeat_lost` (`error`, once per outage) / `worker.heartbeat_recovered` (`info`), `{ worker }`; see [flows](flows.md#heartbeat-watch-worker-outage-detector).
- WebSocket (`live.ts`, `server-logs.ts`, `server-install.ts`): `ws.connected` / `ws.disconnected` (`info`; `{code, reason (≤200 chars), url, [serverId]}`) / `ws.error` (`warn`). An invalid per-server `:id` emits nothing, so every `connected` pairs with a `disconnected`; `/ws/live` has no `serverId`.
- HTTP errors (`plugins/error-diag.ts`): `http.5xx` (`error`; only status ≥500; `{method, url, status, err, stack (≤2000 chars)}`) and `http.unhandled_rejection` (`fatal`). After an unhandled rejection the plugin logs `fatal`, waits up to 2 s for the emit and exits with code 1 so the container restart policy replaces the process (`{ exitOnUnhandledRejection: false }` in the test harness). 5xx responses never echo `err.message` (it can carry SQL and bridge internals); the detail lives only in `http.5xx`.
