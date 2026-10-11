# `api` — public surface

Routes are registered in [`apps/api/src/server.ts`](../../../apps/api/src/server.ts) and split across files in [`apps/api/src/routes/`](../../../apps/api/src/routes/). Schemas are Zod via `fastify-type-provider-zod`. Interactive docs are served at `/api/docs`. Operations that do not declare their own get `tags` (first path segment below `/api/v1`), `summary` (`METHOD path`) and a stable snake-case `operationId` (`get_servers_by_id`) from the `onRoute` hook in [`lib/openapi-defaults.ts`](../../../apps/api/src/lib/openapi-defaults.ts).

The complete list of routes with their access rule and audit policy is generated from the code: [route-reference.md](./route-reference.md). The tables below describe the behaviour, payloads and examples of the routes that need more than a one-line entry.

## Conventions

- **Authentication**: cookie `__Host-sid` (`Secure; HttpOnly; SameSite=lax; Path=/`). Set on `GET /api/v1/auth/steam/callback`. `POST /api/v1/auth/logout` ends the current panel session; `DELETE /api/v1/me/sessions` ends every session of the player. As an alternative for programmatic access, requests may carry `Authorization: Bearer sqp_…` (an API token minted via `/api/v1/me/tokens`) — the cookie path takes precedence when both are present. Token-managing routes (`/api/v1/me/tokens*`) reject Bearer auth.
- **Identity anchor**: `players.steam_id64` (bigint). There are no email/password accounts. All sessions and permissions are keyed on Steam ID.
- **Authorisation**: every authed route declares `config.permissions: PermissionKey[]`. Anonymous → 401. Missing permission → 403.
- **Session scope** (VIPSUB-5): a Steam login whose role has no `panel_access` receives a session with `sessions.scope = 'self_service'`. Such a session is honoured only on routes that declare `config.selfService: true`; on every other route [`plugins/auth.ts`](../../../apps/api/src/plugins/auth.ts) drops `req.user`/`req.session`, so the request is treated as anonymous and answers 401. The gate lifts automatically as soon as the player actually holds `panel_access`. Self-service routes take **no** player id — the subject is always `req.user.playerId`.
- **Audit**: every mutation must declare `config.audit: { action, resource }`. The CI gate [`audit-coverage.test.ts`](../../../apps/api/test/audit-coverage.test.ts) fails the build otherwise.
- **bigserial IDs**: `audit_log.id` is serialized as a string to survive `JSON.stringify`.
- **Error envelope**: every error answers with the same flat JSON object `{ "error": "<snake_case_code>", "message"?: string, … }` and keeps its HTTP status; route-specific extras (`required_permission`, `current_sha256`, `retry_after_s`, …) sit next to `error`. Errors Fastify and its plugins generate are mapped to it centrally in [`plugins/error-diag.ts`](../../../apps/api/src/plugins/error-diag.ts): a schema-validation failure is `400 { error: 'validation_failed', message }` (the message names the `body/…`, `query/…` or `params/…` path), an unmatched route is `404 { error: 'not_found' }`, a rate-limited request is `429 { error: 'rate_limited' }`, a malformed body is `400 bad_request`, an oversized one `413 payload_too_large`; an error thrown with a snake_case message (`stale_base`) answers with that message as the code. Any 5xx is `{ error: 'internal_error', request_id }` and never echoes the error text. Clients read `error` (`apiFetch`/`jsonBody()` in the web app), never the English `message`.

## Authentication and account

| Method | Path | Purpose | Permissions |
|---|---|---|---|
| GET | `/api/v1/auth/steam/login` | Generates a random nonce (base64url, 16 bytes), stores it in Redis (`steam-nonce:{nonce}`, TTL 300 s) and a `__Host-steam-nonce` cookie, then redirects to `steamcommunity.com/openid/login`. Optional `?return_to=` is kept with the nonce only when it is on the exact allow-list (`/appeal`); anything else is ignored, so the login is never an open redirect. | none |
| GET | `/api/v1/auth/steam/callback` | Validates nonce cookie↔query match, single-use Redis nonce, `return_to` host-binding to `PANEL_PUBLIC_URL` and the signed `n` inside it equal to the query nonce (`400 return_to_mismatch` otherwise), Steam `check_authentication`, and `openid.response_nonce` replay guard (`steam-response-nonce:{nonce}`, TTL 3600 s, NX). On success: upserts `players` row, runs `claimFirstOwner`, checks permissions; issues a `__Host-sid` cookie and redirects to `/` for a role with `panel_access`, or to `/me` with a `self_service`-scoped session for one without (VIPSUB-5 #171); an allow-listed `return_to` from the login replaces that landing page. The callback's query string is kept out of the automatic request log. | none |
| GET | `/api/v1/auth/discord/login` | DISCORD-4 step 1. Generates a random `state` (base64url, 16 bytes), stores it in Redis (`discord-oauth-state:{state}`, TTL 300 s, bound to the caller's `player_id`) and a `__Host-discord-state` cookie, then redirects to `discord.com/oauth2/authorize` with `scope=identify`. 503 `oauth_not_configured` when `DISCORD_CLIENT_ID`/`DISCORD_CLIENT_SECRET` are unset. | session |
| GET | `/api/v1/auth/discord/callback` | DISCORD-4 step 2. Requires `state` cookie ↔ query match **and** a Redis record owned by the caller (403 `state_mismatch`); a missing/expired record is 400 `state_expired`; the record is consumed single-use. Exchanges the code (form POST to `discord.com/api/oauth2/token`, HTTP Basic credentials), reads `users/@me`, and inserts `player_discord_links`. 409 `already_linked_self` when the player already has a link, 409 `already_linked_other` when the Discord account belongs to another player, 502 `discord_exchange_failed` when Discord rejects the exchange. On success writes an `integration.discord.link` audit row and redirects to `/players/{playerId}`. | session |
| POST | `/api/v1/auth/logout` | Revoke current session, clear `__Host-sid` cookie. | session |
| GET | `/api/v1/me` | Current player and what the web shell gates on. Returns `{ player_id, steam_id64, canonical_name, avatar_url, permissions, squad_permissions, can_manage_ban_sources, can_manage_clans, can_manage_issues, can_manage_economy, can_handle_reports, can_manage_media, combat_view, economy_enabled }` (response schema in `routes/auth.ts`; `economy_enabled` comes from the `economy_settings` singleton, cached in-process for 5 s by `lib/economy-settings.ts` and invalidated when `PUT /api/v1/settings/economy` commits). The `can_*`/`combat_view` booleans are role flags with no catalogue key: `combat_view` gates the player card's combat tabs, `can_manage_media` the media publishing switch (#157). | session |
| GET | `/api/v1/me/names` | Own names: `{ canonical_name, persona_name, history: [{ name, first_seen_at, last_seen_at }] }`. History comes from `player_name_history`, newest `last_seen_at` first, capped at 50 rows. Deliberately **not** folded into `/api/v1/me`, which the panel's top nav fetches on every page. Panel-only (no `selfService`). | session |
| GET | `/api/v1/me/sessions` | List own **unexpired** sessions (`expires_at > now()`); `current: true` on the request's session, which is always returned first, the rest ordered by `last_activity_at` descending. | session |
| DELETE | `/api/v1/me/sessions/:id` | Revoke own session by id. 404 for foreign session. | session |
| DELETE | `/api/v1/me/sessions` | Revoke all own sessions. | session |
| GET | `/api/v1/me/tokens` | List own API tokens (id, name, scopes, created_at, last_used_at, revoked_at): every active token plus the 50 most recently revoked ones. Never returns plaintext or hash. | session |
| POST | `/api/v1/me/tokens` | Mint a new API token. Body: `{ name: string (1..100), scopes: string[] }`. `scopes ⊆ caller.permissions` (422 `invalid_scopes` otherwise). Hard cap of 25 active tokens per user (409 `too_many_active_tokens`), enforced under a per-player advisory lock so parallel creates cannot exceed it. Returns `{ id, name, scopes, created_at, plaintext: 'sqp_<uuid>_<random>' }` — plaintext appears **once**. | session |
| DELETE | `/api/v1/me/tokens/:id` | Soft-revoke own token (sets `revoked_at`). Idempotent — second call returns `{ ok: true, already_revoked: true }`. 404 for foreign token. | session |

Removed surfaces (no longer exist): `POST /api/v1/auth/login`, `POST /api/v1/me/totp/*`, `POST /api/v1/setup/{org,owner,finalize}`, `GET /api/v1/setup/check-env`, `POST /api/v1/setup/init`.
## VIP self-service (VIPSUB-5)

Implemented in [`apps/api/src/routes/vip-subscriptions.ts`](../../../apps/api/src/routes/vip-subscriptions.ts). Every route below declares `config.selfService: true`, so it is the only surface a session without `panel_access` can reach. Currency is internal ECON bonus points only — there is no payment provider, and integrating one is out of scope.

| Method | Path | Purpose | Permissions |
|---|---|---|---|
| GET | `/api/v1/me/tiers` | Purchasable tiers: active, priced, with `default_days`, and whose role neither opens the panel nor is a system role. `{ rows: [{ tier_id, name, description, role_id, days, price_bonuses }] }`. | session (self-service) |
| GET | `/api/v1/me/bonus-balance` | Own `{ player_id, balance, role_id, role_expires_at }`. | session (self-service) |
| GET | `/api/v1/me/bonus-transactions` | Own ledger, cursor-paginated (`limit`, `before`). | session (self-service) |
| GET | `/api/v1/me/subscriptions` | Own subscriptions, newest first, with `tier_name`. | session (self-service) |
| POST | `/api/v1/me/purchases` | One-off tier purchase for bonus points. Body `{ tier_id }`. Charges the price, grants the timed role (extending from the later of now and the current expiry) and enqueues the Admins.cfg sync. 409 `insufficient_balance` / `role_conflict` / `role_permanent` / `tier_not_purchasable` (also for a deactivated tier) / `economy_disabled`, 403 `role_grants_panel_access`, 404 `tier_not_found`. | session (self-service) |
| POST | `/api/v1/me/subscriptions` | Recurring subscription. Body `{ tier_id }`. Charges the first period, then records `price_bonuses`/`renews_every_days` as a **snapshot** and schedules `next_renewal_at` six hours (`VIP_RENEWAL_LEAD_MS`) before the granted `role_expires_at`, so the role never lapses ahead of the hourly renewal. 409 `tier_not_purchasable` for a deactivated or unpriced tier. 409 `already_subscribed` (one active subscription per player, enforced by a partial unique index). | session (self-service) |
| DELETE | `/api/v1/me/subscriptions/:id` | Cancel own subscription: `status = 'cancelled'`, `cancelled_at = now`. **The paid period is kept** — `role_id`/`role_expires_at` are untouched. 404 for a foreign or already-inactive subscription. | session (self-service) |
| GET | `/api/v1/players/:playerId/subscriptions` | A player's subscriptions. | `panel_access`, `player:view` |
| POST | `/api/v1/players/:playerId/subscriptions` | Admin grant from the player card. Body `{ tier_id, renews_every_days?, price_bonuses? }`. Requires **both** `can_manage_economy` and `can_assign_roles`, mirroring the ECON-6 privilege-shop guard: the operation spends the ledger *and* grants a role. Like `PUT /api/v1/players/:playerId/role`, a non-Owner actor is also refused (403 `role_exceeds_actor_permissions` / `cannot_change_own_role` / `target_outranks_actor`) when the tier's role — including its in-game Squad permissions — exceeds the actor's own grants; `POST /api/v1/players/:playerId/bonus-purchases` applies the same check. | `can_manage_economy` + `can_assign_roles` |

The spend-and-grant transaction itself lives in [`packages/db/src/economy/vip-grant.ts`](../../../packages/db/src/economy/vip-grant.ts) (`planVipGrant` / `applyVipGrant`) and is shared by the privilege shop, these routes and the `role-expirer` renewal tick — the worker cannot import `apps/api/src/lib/`.

Removed surfaces (no longer exist): `POST /api/v1/auth/login`, `POST /api/v1/me/totp/*`, `GET /api/v1/auth/discord/*`, `POST /api/v1/setup/{org,owner,finalize}`, `GET /api/v1/setup/check-env`, `POST /api/v1/setup/init`.

## First-time setup

| Method | Path | Purpose | Permissions |
|---|---|---|---|
| GET | `/api/v1/setup/status` | Returns `{ setup_completed, first_owner_claimed }`. Used by `/setup` and the dashboard layout to decide whether the panel should collect organization metadata before entering the dashboard. | none |
| POST | `/api/v1/setup/complete` | Owner-only finalization. Body: `{ organization_name }`. Sets `panel_meta.setup_completed=true` and persists the organization name. Returns 410 when setup is already complete, 401 without a session, and 403 when the session is not Owner. | Owner session |

## Service integrations

### Team balancer proposals

| Method | Path | Purpose | Permissions |
|---|---|---|---|
| POST | `/api/v1/integrations/balancer/proposals` | Signed service endpoint the SquadJS team-balancer exporter pushes one dry-run proposal snapshot to. Disabled (503 `balancer_webhook_disabled`) unless `BALANCER_WEBHOOK_SECRET` is set. A new snapshot supersedes the open one for the same server and mode and prunes that server's `superseded`/`dismissed` snapshots received more than 30 days ago. | HMAC only |

Required headers:

- `x-balancer-timestamp`: ISO-8601 timestamp (or whole unix seconds) used in the signature payload. Must be within 300 s of the panel's clock (either direction); a stale or future timestamp is rejected with 401 `invalid_signature`, so a captured request cannot be replayed later.
- `x-balancer-signature`: `sha256=<hex>` HMAC-SHA256 of `<x-balancer-timestamp>.<canonical-json-body>` using `BALANCER_WEBHOOK_SECRET`.

Body:

```json
{
  "source_snapshot_id": "balancer-snapshot-001",
  "server_id": "0190abcd-0000-7000-8000-0000000000a1",
  "mode": "squad",
  "generated_at": "2026-07-27T08:55:00.000Z",
  "layer": "Yehorivka_RAAS_v1",
  "gamemode": "RAAS",
  "schema_version": 1,
  "signals": { "win_streak": 4, "ticket_diff": -320, "one_sided_rounds": 3 },
  "proposal": [
    {
      "subject_type": "squad",
      "subject_id": "sq-alpha",
      "label": "Alpha",
      "current_team": 1,
      "target_team": 2,
      "state": "should_move"
    }
  ]
}
```

`mode` is `squad` or `player`; `state` is `on_target`, `no_change` or `should_move` and is the only thing the review UI derives its green/gray/red colouring from. `signals` and `proposal` are stored verbatim as `jsonb` and versioned by `schema_version`, so an exporter payload change needs no migration; unknown extra fields inside a proposal entry are preserved. `source_snapshot_id` is the idempotency key: redelivering the same id returns `200 { ok: true, duplicate: true }` and only refreshes `received_at` of a still-`open` row — the stored content is never rewritten, so a reviewed/dismissed snapshot keeps matching the operator's decision; a redelivery naming a different `server_id` or `mode` → 409 `snapshot_identity_mismatch`. A new snapshot returns `202` and flips the previous still-`open` snapshot for the same `(server_id, mode)` pair to `superseded`; deliveries for one pair are serialised with a transaction-scoped advisory lock, so at most one snapshot per pair is `open`. Unknown or soft-deleted `server_id` → 404 `server_not_found`; bad signature → 401 `invalid_signature`; timestamp outside the window → 401 `stale_timestamp`.

Ownership boundary: SquadJS owns the planner, the ELO/history weighting and any runtime chat vote. This panel owns the review surface, the threshold rules and the operator decision history. **The panel never executes a team change** — `RCON_OPERATOR_COMMANDS` contains no team-change verb and this slice adds none.

### Team balancer review and rules

| Method | Path | Purpose | Permissions |
|---|---|---|---|
| GET | `/api/v1/balancer/settings` | Singleton threshold/rules row (snake_case) under `{ settings }`. Returns the column defaults when no row exists yet. | `balancer:view` |
| PUT | `/api/v1/balancer/settings` | Partial upsert of the singleton. Body accepts any subset of `enabled`, `win_streak_threshold` (≥1), `ticket_diff_threshold` (≥0), `one_sided_rounds_threshold` (≥1), `quorum` (≥0), `pass_threshold_pct` (0–100), `require_moderator_veto`, `prefer_squad_grouping`, `player_level_enabled`; an empty body is 400. Audit: `balancer.settings.update`. | `balancer:edit` |
| GET | `/api/v1/balancer/proposals` | Cursor page of stored snapshots, newest `generated_at` first. Query: `server_id` (uuid or `all`), `status`, `mode`, `cursor`, `limit` (≤100). Each item carries the raw `signals`/`proposal` blobs plus an `evaluation` verdict (`{triggered, reasons[]}`) computed from the current thresholds. Returns `{ items: [], next_cursor: null }` with HTTP 200 when no snapshot has ever arrived. Malformed cursor → 400 `invalid_cursor`. | `balancer:view` |
| GET | `/api/v1/balancer/proposals/:id` | One snapshot plus its `decisions[]` history, newest first. 404 `proposal_not_found`. | `balancer:view` |
| POST | `/api/v1/balancer/proposals/:id/decision` | Records an operator verdict: `{ decision: 'acknowledge'\|'veto'\|'dismiss', veto_reason_kind?, veto_reason? }`. A `veto` without `veto_reason` is 400 `veto_reason_required`. `acknowledge`/`veto` set the snapshot to `reviewed`, `dismiss` to `dismissed`; a `superseded` snapshot is 409 `proposal_superseded` and keeps its status. Returns 201. Audit: `balancer.proposal.decision`. | `balancer:edit` |

## RBAC reference

### Permissions

| Method | Path | Purpose | Permissions |
|---|---|---|---|
| GET | `/api/v1/permissions` | Full registered permission registry from `@squad/shared-config` — array of `{key, category, label, dangerous?, unimplemented?}`. The web role editor imports `SQUAD_PERMISSIONS` from `@squad/shared-config` directly, so this endpoint serves API-token clients only. | `role:view` |

### Roles

| Method | Path | Purpose | Permissions |
|---|---|---|---|
| GET | `/api/v1/roles` | List all roles with `permissions[]` and `assigned_users_count`. Sorted `is_system_role DESC, name ASC`. | `role:view` |
| GET | `/api/v1/roles/:id` | Single role detail. 404 if not found. | `role:view` |
| POST | `/api/v1/roles` | Create role. Body: `{name, color, description?, permissions: PermissionKey[]}`. 409 `role_name_taken` on duplicate name. 400 when `panel_access` is off but a panel flag is on: `panel_access_required_for_role_management` (`can_assign_roles`/`can_edit_roles`), `panel_access_required_for_view_ips`, or `panel_access_required` (any other `can_*` flag). 403 `role_exceeds_actor_permissions` (`capabilities[]`) when a non-Owner requests a flag or Squad permission they do not hold. Returns 201 with the new role object. Audit: `role.create` with `target_id` = new role id and `after` snapshot. | `role:create` |
| PUT | `/api/v1/roles/:id` | Update role (name, color, description, permissions). 400 `owner_role_immutable` for the system Owner role. The same `panel_access` flag-dependency 400s as `POST`, checked on the stored role merged with the request. 403 `role_exceeds_actor_permissions` (`capabilities[]`) when the edit newly grants a flag or Squad permission a non-Owner editor does not hold (capabilities the role already had are unaffected). 409 `role_name_taken` on duplicate name. Invalidates permission cache for all role carriers. Audit: `role.update` with `before`/`after` snapshots (flags + `squad_permissions`). | `role:edit` |
| DELETE | `/api/v1/roles/:id` | Delete role. Cascades `players.role_id` to NULL. 400 `owner_role_immutable` for Owner. Invalidates permission cache before deletion. Audit: `role.delete` with the `before` snapshot. | `role:delete` |

### Users

| Method | Path | Purpose | Permissions |
|---|---|---|---|
| GET | `/api/v1/users` | Players with a non-NULL `role_id`, joined to `roles`. Sorted `last_seen_at DESC, id DESC`. Keyset-paginated: `limit` (default 200, max 500) and `cursor`; when more rows exist the response carries the next cursor in the `X-Next-Cursor` header (the body stays a bare array); a malformed `cursor` answers `400 invalid_cursor`. Returns `{steam_id64, canonical_name, last_seen_at, role: {id, name, color, is_system_role}, assigned_at, assigned_by, discord_linked}`. `assigned_at`/`assigned_by` are NULL in this iteration. `discord_linked` (DISCORD-4) is a boolean derived from a LEFT JOIN on `player_discord_links` — the raw `discord_user_id` is never part of this list. | `user:view` |

## Servers

| Method | Path | Purpose | Permissions |
|---|---|---|---|
| GET | `/api/v1/servers` | List + per-server `rcon_state` / `player_count` / `last_poll_at` from Redis. | `server:view` |
| POST | `/api/v1/servers` | Create row in `pending`. Allocates ports, generates RCON password, encrypts and stores. 409 `port_conflict` for a port another container server uses, 409 `slug_in_use` for a slug an active server holds. | `server:create` |
| POST | `/api/v1/servers/external` | Register a Squad server the panel does **not** host (`runtime='external'`). Body: `{ display_name, slug, description?, rcon_host, rcon_port, rcon_password, query_port, game_port?=7787, max_players?=100 }`. Stores the given password encrypted with `rcon_host` pinned in `server_credentials`, writes `server_settings` with the remote ports (`install_path=''`, `beacon_port=15000` placeholder), and creates the row already in `running` — external servers have no lifecycle of their own and stay `running` so worker-rcon polls them. No bridge call, no install. Skips the port-collision check (other host). `rcon_host` must be remote: loopback, unspecified and link-local literals (IPv4, IPv6, IPv4-mapped), `localhost`/`*.localhost`, `*.docker.internal`/`*.containers.internal`, single-label names and non-canonical numeric forms (`127.1`, `2130706433`) answer 400; `rcon_password` must not contain CR, LF or NUL (400) — see `rconHostString` / `rconPasswordString` in `@squad/shared-types` (#34). 409 `slug_in_use` on an active duplicate slug. Audit `server.create_external`. Returns 201 `{ id, status:'running', runtime:'external' }`. | `server:install` |
| PUT | `/api/v1/servers/:id/external-connection` | Repoint an external server: `{ rcon_host?, rcon_port?, rcon_password?, query_port?, game_port?, max_players? }` (at least one). An omitted `rcon_password` keeps the stored secret. `rcon_host` and `rcon_password` follow the same rules as on create (400 for a panel-internal host or a password with CR/LF/NUL, #34). worker-rcon replaces the per-server supervisor on its next reconcile (≤15 s) when host/port/password change. 409 `not_external_server` for a panel-hosted row (use `PUT /settings`). Audit `server.update_external_connection`. Returns the effective connection (never the password). | `server:edit_settings` |
| GET | `/api/v1/servers/:id/log-source` | Remote `SquadGame.log` source of an external server. `{ configured:false, status:null }` until set up; afterwards `{ configured:true, kind:'ssh', ssh_host, ssh_port, ssh_user, log_path, enabled, public_key, host_key_fingerprint, key_version, updated_at, status }` where `status` is worker-log-ingest's Redis key `log-source:status:<id>` (`state: connecting\|connected\|error`, `lines`, `last_line_at`, `error`) or `null`. 409 `not_external_server` for a panel-hosted row. | `server:view` |
| PUT | `/api/v1/servers/:id/log-source` | Create/update the SSH log source: `{ ssh_host, ssh_port?=22, ssh_user, log_path, enabled?=true, regenerate_key?=false }`. `log_path` must be absolute and match `[A-Za-z0-9._/-]` with no `..` (it is placed inside `tail -F -- '<path>'`). On the first PUT (or `regenerate_key`) the API generates an RSA-3072 key pair, stores the private key encrypted with `APP_ENCRYPTION_KEY` and returns the `authorized_keys` line as `public_key` (`key_version` increments). A changed host/port clears `host_key_fingerprint` so the worker re-pins the next host key (trust on first use). Audit `server.log_source.update`. | `server:edit_settings` |
| DELETE | `/api/v1/servers/:id/log-source` | Remove the source and its status key. 404 `log_source_not_configured` when none. Audit `server.log_source.delete`. | `server:edit_settings` |
| GET | `/api/v1/servers/:id/roster` | Live roster from worker-rcon's Redis snapshots. `players[]` come from `rcon:roster:{id}` (`ListPlayers`, resolved to panel `player_id` by EOS id, then SteamID64). `teams[]` (`{ team_id, name }`, the unit name as `ListSquads` names it, e.g. «58th Motorized Brigade») and `squads[]` (`{ team_id, squad_id, name, size, locked, is_command_squad }`) come from `rcon:squads:{id}`, which expires 90 s after the last successful poll — both are `[]` whenever that key is missing, and the UI renders the roster from `players` alone in that case. The creator identity of a squad is not exposed; the roster rows carry `is_leader`. Each player also carries `squad_crown`: `null`, or `{ color: 'grey' | 'red', squads: [{ squad_name, team_id, squad_id, created_at, handoffs: [{ to_name, reason, at }], disbanded_at, abandoned_at }] }` from worker-rcon's `rcon:squad-crowns:{id}` hash (matched by `eos_id`; a malformed field yields `null` for that player only). `team_factions[]` (`{ team_id, faction }`, teams 1 and 2) is the faction from the server's open match (`matches.team1_faction` / `team2_faction`, `ended_at IS NULL`, latest `started_at`); a side whose faction the log has not named is omitted, and the list is `[]` when no match is open. `{ polled_at: null, players: [], teams: [], squads: [], team_factions: [] }` before the first poll. | `server:view` |
| GET | `/api/v1/servers/:id` | Full detail: settings, RCON status, container inspect+stats, host info. For an external server no bridge call is made: `container` is `null`, `host.address` is the RCON host and `connection: { rcon_host, rcon_port }` is set (`null` for container rows). | `server:view` |
| DELETE | `/api/v1/servers/:id` | **Soft-delete + backup orchestrator**. Phase 1 reads every allowed `.cfg` via `bridge.fileRead` and inserts one `config_versions` row per file with `message = 'deletion-backup-marker <iso>'`. If 0 files were read the route returns 500 `delete_failed` and leaves the server alive. Phase 2-4 are best-effort: `container_stop` (30 s) + `container_rm`, `directory_delete` on `configs/{uuid}` and `saved/{uuid}`, `ufw_rule remove` × 4 (game/query/beacon/rcon). Phase 5 sets `servers.deleted_at = now()`, `deleted_by_steam_id64 = <actor>`, `deletion_backup_marker_id = <first-row-id>`. Audit row written by the route (`server.delete`). On success emits a `server.deleted` LiveEvent. Response: `{ ok, backup_marker_id, files_backed_up, files_attempted, container_removed, configs_dir_removed, saved_dir_removed, ufw_rules_removed, errors[] }`. Repeating the call on an already-soft-deleted server returns 404. | `server:delete` |
| POST | `/api/v1/servers/:id/start` | Replaces a stopped container (`container_rm` when one exists) with a fresh `container_run` built from the current `server_settings` — ports, players, tickrate, multihome and the optional memory/PID limits (#157) — so settings changed since the last start take effect. 409 `depot_update_in_progress` while the `depot:updating` lock is held — every container mounts the shared depot volume, so a server started mid-update would boot on a half-written install. 400 `server_not_installed` without settings, and for a `pending`/`failed` server that has no `container_id` (an install writes it only on completion): run `POST /install` first. | `server:start` |
| POST | `/api/v1/servers/:id/stop` | Sets `servers.status='stopping'` and emits `server.status` LiveEvent **before** the RCON sequence so the UI updates instantly and a process crash mid-stop leaves a state the reconciler can resolve. Then worker-rcon queued `AdminBroadcast` when connected, direct RCON fallback only if the command was not accepted → 15 s wait → worker-rcon queued `AdminEndMatch` or direct fallback → `container_stop` (60 s grace). | `server:stop` |
| POST | `/api/v1/servers/:id/restart` | `container_stop`, then the container is replaced by a fresh `container_run` from the current `server_settings` (as `start` does, resource limits included), and a failed stop that leaves the container running answers 502 `container_stop_failed` without a start. Emits `server.restart.requested`/`done`/`failed` diag events. 400 `server_not_installed` without settings or for a never-installed (`pending`/`failed`, no `container_id`) server. 409 `depot_update_in_progress` while the `depot:updating` lock is held (same reason as `start`). | `server:restart` |
| POST | `/api/v1/servers/:id/update` | Runs a SteamCMD depot update for a `stopped`/`ready` server (409 `server_must_be_stopped` otherwise). Shares the fleet-wide `depot:updating` lock and `depot:progress` Redis Stream with `POST /api/v1/depot/update` below — it's the same underlying `bridge.depot_update` call, just without the stop/restart orchestration, so either action's progress is watchable from `GET /api/v1/depot/progress/ws`. 409 `depot_update_in_progress` if the lock is already held. The depot is one volume mounted into every Squad container, so the route also returns 409 `{error:'servers_running', server_ids}` while any other non-deleted container server is `installing`/`starting`/`running`/`stopping` (an install ends with a `container_run` that mounts the depot; checked after taking the lock, which it then releases); stop those servers first or use `POST /api/v1/depot/update` with `server_ids`. `server:update` is therefore marked dangerous. Returns `{status:'started', server_id, started_at}` immediately; the update itself runs in the background. A non-zero SteamCMD `exit_code` is recorded as `depot:last_update` `failed` and a `final:'error'` done frame. | `server:update` |
| POST | `/api/v1/servers/:id/reconcile` | Forces a single-server reconciliation: calls `container_inspect` once, maps the docker state, updates `servers.status` if it changed, and emits `server.status` LiveEvent. Returns `{ inspected_state, inspected_running, previous_status, new_status, changed }`. 502 `bridge_unavailable` when the bridge throws — the next call can recover. 404 for unknown/soft-deleted servers. Audit `server.reconcile`. Use this when ops sees a server stuck in `starting`/`stopping`/`installing` longer than expected. | `server:view` |
| GET | `/api/v1/servers/:id/events` | Recent envelopes from `events:server:{id}` (XREVRANGE, default 100). The web events page reads the persisted `events` table through `GET /api/v1/events`, so this endpoint serves API-token clients only. | `server:view` |
| GET | `/api/v1/servers/:id/rnsquadjs` | RNSquadJS sidecar status. Returns `{ server_id, mode: 'production'\|'shadow'\|'legacy', cutover, status: { state: 'connected'\|'disconnected', last_change } \| null }`. `cutover` is `SISMEMBER rnsquadjs:cutover-servers` and decides `mode` outright; a non-member falls back to `shadow` when the `:shadow` heartbeat key is live, else `legacy`. `status` reads **both** heartbeat keys the sidecar publishes (`rnsquadjs:status:{id}` in production mode, `rnsquadjs:status:{id}:shadow` in shadow mode, each `SET … EX 300` and rewritten every 10 s while the sidecar runs, even when the RCON state does not change) and is `null` when no heartbeat arrived inside that TTL, i.e. the sidecar has been gone for 5 minutes — a first-class state, not an error. Read-only, `audit:false`. 404 for unknown/soft-deleted servers. | `server:view` |
| POST | `/api/v1/servers/:id/rnsquadjs` | Per-server sidecar cutover / rollback. Body `{ mode: 'production'\|'shadow' }`. `production` claims the per-server `rnsquadjs:cutover:pending` hash field (HSETNX), SADDs the cutover set and returns 202 `{status:'switching'}` immediately, then after one worker-log-ingest reconcile tick (16 s) writes the sidecar config and relaunches the container — re-checking set membership either side of the wait so a concurrent rollback wins. A repeat `production` while a cutover is pending answers 202 `switching` without a second task; one for a server already in the set answers 200 `{status:'active'}` without recreating the sidecar. On startup the API finishes every cutover still pending in the hash (one interrupted by a restart). `shadow` stands the shadow sidecar back up **before** SREM so the legacy tailer only resumes once a publisher exists. Audit `server.rnsquadjs.cutover`. | `server:stop` |
| GET | `/api/v1/servers/:id/seed-call` | Returns the manual “need seeders” availability, cooldown seconds, and a `steam://connect/<host>:<game-port>` join link. `<host>` is the panel host (bridge `host_info`, cached 60 s) for a container server and the stored `rcon_host` for an external one. | panel access |
| POST | `/api/v1/servers/:id/seed-call` | Emits `seed.call_sent`, materializes AUTO-3 alerts for subscribed players, and fans out to DISCORD-2. Limited to once per server per two hours; the cooldown is released when publishing the event or notifying subscribers fails (500), so a failed call can be retried. Requires `chat` or `manageserver`. | session + `chat`/`manageserver` |
| GET | `/api/v1/seed-subscriptions` | Lists the current player’s per-server `email`/`webpush` seed subscriptions. | panel access |
| PUT | `/api/v1/servers/:id/seed-subscription` | Idempotently enables or disables one seed notification channel for the current player and server. | panel access |

### External servers and container-only routes

Every route that needs a container, the config tree or the host bridge answers **409 `external_server`** for a `runtime='external'` row, before any bridge call: `start`, `stop`, `restart`, `force-stop`, `install` (+ progress/ws), `update`, `reconcile`, everything under `/configs`, `/rotation`, `/metrics`, `/logs/files`, `/rnsquadjs`, and a port change through `PUT /settings` (non-port settings such as `chat_commands_enabled`/`rules_text`/`max_players` still save). RCON-driven routes (players, roster, map, messaging, moderation, seed call, scheduled tasks) work unchanged. `DELETE` soft-deletes the row without a config backup (`files_attempted: 0`) and without touching the bridge. The status reconciler ignores external rows entirely, so they never flip to `stopped`.

## Server archive (soft-deleted servers)

Backed by [`apps/api/src/routes/server-archive.ts`](../../../apps/api/src/routes/server-archive.ts). All `WHERE deleted_at IS NOT NULL` queries — the active-server routes above filter `deleted_at IS NULL` so a soft-deleted server returns 404 from those endpoints.

| Method | Path | Purpose | Permissions |
|---|---|---|---|
| GET | `/api/v1/servers/archive` | List soft-deleted servers ordered `deleted_at DESC`. Returns `{ items: ArchiveServer[], total }`. | `server:view` |
| GET | `/api/v1/servers/archive/:id` | Archive detail: server meta + `serverSettings` snapshot + deduped list of backup `config_versions` rows (latest per filename, `WHERE message LIKE 'deletion-backup-marker%'`). Returns `{ server, settings, backups[] }`. 404 if not soft-deleted. | `server:view` |
| GET | `/api/v1/servers/archive/:id/configs/:filename` | Read content of the most recent backup version of one cfg file. Returns `{ id, filename, content, sha256_hex, created_at, message }`. 404 if no backup row exists. | `config:view` |
| POST | `/api/v1/servers/archive/:id/restore` | Create a NEW server row (UUIDv7) with metadata copied from the archive. Body: `{ slug: ^[a-z0-9-]+$ (1-64), display_name? }`. 409 `slug_in_use` when an active row already owns the slug (partial unique index `servers_slug_active_key`). Optional `game_port`/`query_port`/`beacon_port`/`rcon_port` override the archived ports; 409 `duplicate_ports` when the resulting four ports are not distinct and 409 `port_conflict` when an active container server already uses one of them (same check as `POST /api/v1/servers`). 404 when the archive is missing. Audit `server.restore`. Emits `server.restored` LiveEvent. Returns 201 `{ id, archive_id, slug, display_name, status:'pending', next_steps[] }`. **Does NOT install or copy configs** — operator must continue with `POST /servers/:id/install`, then `POST /servers/:id/restore-configs`. | `server:install` |
| POST | `/api/v1/servers/:id/restore-configs` | Overlay backup configs from an archive onto a freshly-installed server. Body: `{ from_archive_id: uuid }`. Reads `config_versions` rows with `message LIKE 'deletion-backup-marker%'` for the archive, skips `Rcon.cfg` (preserves the new server's password) and `License.cfg` (rendered only from the new server's `server_credentials` by `syncLicenseCfg`, #10), `bridge.fileAtomicWrite`s each onto `configs/{newId}/ServerConfig/`, then inserts one fresh `config_versions` row per restored file (`message = "restored from server <archiveId> backup <iso>"`). Audit `server.restore_configs`. 404 if either the new server or the archive is missing. Returns `{ ok, archive_server_id, files_restored, files_skipped[], files_missing[], config_version_ids[], errors[] }`. | `config:edit` |

Example: list archive

```bash
curl -sS -H "Cookie: __Host-sid=$SID" https://panel.local/api/v1/servers/archive | jq .
```

Example: restore

```bash
curl -sS -X POST -H "Cookie: __Host-sid=$SID" -H 'content-type: application/json' \
  -d '{"slug":"alpha-restored","display_name":"Alpha (restored)"}' \
  https://panel.local/api/v1/servers/archive/<archiveId>/restore
# → 201 { id: <newId>, archive_id: <archiveId>, ... }
curl -sS -X POST -H "Cookie: __Host-sid=$SID" https://panel.local/api/v1/servers/<newId>/install
# wait for /install to finish (status=ready)
curl -sS -X POST -H "Cookie: __Host-sid=$SID" -H 'content-type: application/json' \
  -d '{"from_archive_id":"<archiveId>"}' \
  https://panel.local/api/v1/servers/<newId>/restore-configs
curl -sS -X POST -H "Cookie: __Host-sid=$SID" https://panel.local/api/v1/servers/<newId>/start
```

Errors:

| Code | Where | Meaning |
|---|---|---|
| 404 `not_found` | GET archive, GET detail, GET single config, POST restore, POST restore-configs | Archive id is not soft-deleted, or no matching cfg backup row, or new server not installed yet. |
| 404 `archive_not_found` | POST restore-configs | The `from_archive_id` body field does not point at a soft-deleted server. |
| 409 `slug_in_use` | POST restore | An ACTIVE server (deleted_at IS NULL) already owns this slug; the partial unique index blocks the insert. Pick a different slug. |

## Server install

| Method | Path | Purpose | Permissions |
|---|---|---|---|
| POST | `/api/v1/servers/:id/install` | Kicks off the async install pipeline (depot → seedConfigs → ufw → container_run). Returns immediately with `{ status: 'installing', server_id }`. The server is claimed with one conditional `UPDATE … SET status='installing' WHERE status IN ('pending','failed')` before the response, so of two concurrent requests only one starts an install: 409 `install_in_progress` if the server is already `installing`, 409 `{ error: 'server_not_installable', status }` for any other status (an installed server is never re-seeded over its config edits); while it runs the pipeline refreshes `updated_at` every minute so the reconciler's 30-minute stale-install watchdog spares a long depot download. A new attempt clears the previous attempt's progress buffer, and `GET …/install/ws` sends `{done:true, final}` and closes right after the replay when that buffer already ends in `done`/`error`; 409 `depot_update_in_progress` while the `depot:updating` lock is held (same reason as `start`). The pipeline re-checks the lock right before `container_run` and, if an update took it meanwhile, fails the install with `depot_update_in_progress` (server → `failed`) instead of booting on a half-written depot. | `server:install` |
| GET | `/api/v1/servers/:id/install/progress` | Polling-friendly snapshot of the in-memory progress buffer (`app.installProgress`). | `server:view` |
| WS | `/api/v1/servers/:id/install/ws` | Live progress: replays the in-memory buffer, then streams `{ts, step, message}` lines until `done`/`error`. | `server:view` |

## Server configs

| Method | Path | Purpose | Permissions |
|---|---|---|---|
| GET | `/api/v1/servers/:id/configs` | List 19 allowed cfg files with `{name, size, sha256, behavior, exists}`. `behavior` is `hot_reload` / `rotation` / `requires_restart`. | `server:view` |
| GET | `/api/v1/servers/:id/configs/:name` | Tip content + sha256 + behavior class. Secrets are masked as `********` (#10): the `Password=` value of `Rcon.cfg` (sha256 still describes the disk bytes) and the `LicenseKey=` value of `License.cfg` (re-rendered from `server_credentials`, SRV-6). | `server:view` |
| PUT | `/api/v1/servers/:id/configs/:name` | Atomic write + INSERT into `config_versions`. No-op (sha unchanged) short-circuits without touching disk or DB. After write, the RCON reload fires **only for `hot_reload` files** (Admins/Bans/RemoteAdmin/RemoteBan): best-effort `AdminReloadServerConfig` through worker-rcon when connected, direct RCON fallback only if the command was not accepted. For `rotation` / `requires_restart` files no RCON is sent — the outcome is `reload: { applied:false, reason:'not_hot_reload' }`. Outcome surfaced as `reload: { applied, via?, reason? }` so UI can warn that a restart is still needed (e.g. `requires_restart` files). Container sees the new content the instant `rename(2)` completes — the cfg directory is bind-mounted, so no copy/sync. Body: `{ content, message?, base_sha256? }`: with `base_sha256` (the digest the caller's content was loaded from) the write is refused with 409 `{ error: 'stale_base', current_sha256 }` when the file on disk no longer has that digest; the comparison is made inside the per-file write lock (the same one that serializes the write), so two writers holding one base cannot both pass. `POST …/drift/accept` applies the same check against the bytes it read. Audit `config.write` (sha-only, content never persisted). `Rcon.cfg` (#10): a `Password=********` line is written with the real password (current file on disk, else `server_credentials`; restore and drift revert prefer `server_credentials`, see below; 422 `rcon_password_unavailable` when neither exists) and the `config_versions` row stores the masked rendering with the sha256 of the disk bytes. See [flows.md → Config edit](flows.md#config-edit-put-apiv1serversidconfigsname). | `config:edit` |
| GET | `/api/v1/servers/:id/configs/:name/history` | Versions (newest first). Includes `author_email`, `author_ip`, `message`, `sha256`, `size`. Query: `limit` (≤500). | `config:view` |
| GET | `/api/v1/servers/:id/configs/:name/versions/:vid` | Full content of a single past version. `Rcon.cfg`/`License.cfg` secrets are masked, including rows written before #10. | `config:view` |
| GET | `/api/v1/servers/:id/configs/:name/diff?from=:vid&to=:vid` | Unified-diff patch text between two versions. | `config:view` |
| GET | `/api/v1/servers/:id/configs/:name/blame` | Tip content with per-line attribution. Diff and blame mask `Rcon.cfg`/`License.cfg` secrets like `versions/:vid`. Diffs at most the 200 newest versions, ordered by the full-precision `created_at` then `id`; lines older than that window are attributed to its oldest version and the response carries `truncated: true`. Cached in Redis (`config-blame:v3:{tip_id}`, TTL 24 h, key auto-invalidates because the tip id changes on the next write). | `config:view` |
| POST | `/api/v1/servers/:id/configs/:name/restore/:vid` | Creates a NEW version with the old content (never destructive). Body: `{ message? }`. `Rcon.cfg` (#10): the masked `Password=` of the restored row is filled with the password that reproduces its stored sha256 (`server_credentials` first, then the file on disk), else with the `server_credentials` copy — an out-of-band password on disk never wins. Drift revert (`POST …/:name/drift/revert`) resolves the tip the same way. | `config:rollback` |

## Server logs (per-server)

| Method | Path | Purpose | Permissions |
|---|---|---|---|
| WS | `/api/v1/servers/:id/logs/ws` | Live `docker logs -f` via dedicated bridge connection. `?lines=<N≤5000>` for backfill (default 200). 20 s heartbeat frame so proxies don't kill idle sockets. The stream carries the same lines as `SquadGame.log`, player IPs included, so it needs the same permission as the log files (#1239). At most 4 sockets per caller and 32 per API process: past that the socket gets `{error:'too_many_streams'}` and closes with code 1013 (#1298). | `server:download_logs` |
| GET | `/api/v1/servers/:id/logs/files` | Lists on-disk `SquadGame*.log` files under `<saved>/<id>/Logs` via `bridge.squad_log_list`: `{ files: [{ name, size, mtime (RFC3339), is_live }] }`. `is_live` marks the active `SquadGame.log`. | `server:download_logs` |
| GET | `/api/v1/servers/:id/logs/files/:name/download` | Streams the chosen log (`Content-Disposition: attachment`) by piping `bridge.file_read_stream` chunk frames straight to the reply — a multi-hundred-MB file is never buffered whole: while the client reads slower than the bridge sends, the dedicated bridge connection is paused until the reply drains, and an aborted download closes it, cancelling the bridge-side read (#291). `:name` must match `SquadGame*.log` (else 400). | `server:download_logs` |

## Server scheduled tasks

AUTO-2 (#73) task definitions run out-of-band by `@squad/worker-scheduler`
(`runScheduledTaskTick`); this route only manages definitions and surfaces run
history. A task fires on a one-off `scheduled_at` instant or a recurring 5-field
UTC cron `recurrence`. Reads are gated on panel access; mutations are gated per
`task_type` (`restart` → `server:restart`; `set_next_layer`/`change_layer` →
Squad `changemap`; `broadcast` → Squad `chat` **and** `role:edit`, MSG-4 #187).

| Method | Path | Purpose | Permissions |
|---|---|---|---|
| GET | `/api/v1/servers/:id/scheduled-tasks` | Lists tasks (newest first) plus per-type `capabilities` so the UI can hide actions the caller cannot schedule. | panel access |
| GET | `/api/v1/servers/:id/scheduled-tasks/history` | Execution runs (newest first). Query: `from`, `to`, `limit` (≤500). | panel access |
| POST | `/api/v1/servers/:id/scheduled-tasks` | Creates a task. Body: `{ name, task_type, params?, scheduled_at?, recurrence?, enabled?, server_ids? }`. `broadcast` `params` accepts `message` (single) OR `messages: string[1..10]` (rotation, each ≤300 chars) with optional `template_ids`; a 1-element `messages` normalises to `{message}`. `server_ids` (≤50) fans the task out to one row per unique target (path server always included) in a single transaction — the response is the path-server row plus additive `also_created: [{id, server_id}]`, audited with one row for the path-server task whose context lists the other created tasks (`also_created`); an unknown/soft-deleted target 404s and rolls back. A recurring `broadcast` firing more often than every 5 minutes is rejected `400 {error:'interval_too_short', min_interval_minutes:5}`. A one-off `scheduled_at` more than 60 s in the past is rejected `400 {error:'schedule_in_past'}` (the scheduler would otherwise run it at the next tick). Audit `server.scheduled_task.create`. | per `task_type` |
| PATCH | `/api/v1/servers/:id/scheduled-tasks/:taskId` | Updates `name`/`params`/`scheduled_at`/`recurrence`/`enabled`. Setting `enabled:false` stops firing without deleting the rule. Re-timing (`scheduled_at`/`recurrence`) or re-enabling a recurring task moves `last_executed_at` (the scheduler's cursor) to the current minute, so missed occurrences are not replayed; re-timing a one-off task clears it, so an executed task fires again at its new time. The same rule applies to `PATCH …/seed-schedule/:entryId` and, for `scheduled_at`, `PATCH …/rotation-schedule/:entryId`. The 5-minute broadcast floor is re-checked. Audit `server.scheduled_task.update`. Moving a one-off task into the past is rejected `400 schedule_in_past`. | per `task_type` |
| DELETE | `/api/v1/servers/:id/scheduled-tasks/:taskId` | Deletes the task (cascades its run history). Audit `server.scheduled_task.delete`. | per `task_type` |

## Direct player message

MSG-2 (#185). One addressed in-game message to a single panel player, delivered
as RCON `AdminWarn <target> <message>` through the worker-rcon command queue.
The addressee is resolved from the `players` row — EOS id first, SteamID64 as
fallback — so a row carrying neither is rejected rather than mis-addressed.

| Method | Path | Purpose | Permissions |
|---|---|---|---|
| POST | `/api/v1/servers/:id/players/:playerId/message` | Sends one `AdminWarn` addressed to `:playerId` via the worker-rcon queue. Body: `{ message (2..300 after trim), log_to_card? (default false) }` — 300 is the worker's `BROADCAST_MAX_CHARS`, re-asserted when the command is built, so a longer body would be rejected at execution time. `log_to_card: true` also writes one `chat_messages` row keyed on the **addressee** (`player_id` = target, `scope: 'direct'`, `source: 'panel'`), which is what makes it appear in that player's card chat history via `GET /api/v1/chat/messages?playerId=…`; omitted, nothing is stored. Errors: 401 `unauthenticated`, 403 `{error:'forbidden', required_squad_permission:'chat'}`, 404 `player_not_found` (no such row) / `player_not_addressable` (row has neither eos id nor steam id), 400 from the body schema, 502 `{error:'message_failed', reason, detail}` when the worker is not connected (nothing is stored). Success: `{ ok: true, request_id, response }`. Audit `server.player_message` on target type `server`, with the addressee, resolved target, text and `log_to_card` in `after_snapshot`. | Squad `chat` |

## Live event bus (panel-wide)

| Method | Path | Purpose | Permissions |
|---|---|---|---|
| WS | `/api/v1/ws/live` | Push channel for typed `LiveEvent` frames (`server.status`, `server.deleted`, `server.restored`, `rcon.status`, `bridge.connection`). Server pings every 10 s; clients must reply `{"type":"pong"}` within 30 s or the socket is closed (code 4000). The server closes the socket itself when its session is revoked (code 4001) and re-checks the session/API token and `server:view` about every 30 s (each delay is jittered by up to ±20% so sockets do not revalidate in lockstep; 4001 / 4003). High-volume types (`chat.message`, `combat.event`, `rcon.roster`, …) are opt-in via a `{"type":"subscribe","events":[…]}` frame, which also replays the chat/combat tail. See [live-bus component](../live-bus/README.md) for wire formats and producer fan-out. | `server:view` |

## Players

| Method | Path | Purpose | Permissions |
|---|---|---|---|
| GET | `/api/v1/players` | One page of players: `?limit=` (1–500, default 200) and `?offset=` (default 0); `total` is the number of players matching the filters across all pages, not the page size. `?sort=` accepts `nickname` (`canonical_name_normalized`), `last_seen` (`last_seen_at`, default), `created` (`first_seen_at`), `total_time` (`total_time_played_seconds`); `?dir=` accepts `asc` / `desc` (default `desc`); `players.id` ascending is the stable tiebreak. `?filter=new` restricts the result to `first_seen_at >= now() - interval '7 days'` (database clock) and composes with `?q=` rather than replacing it; an active-bans filter is tracked in #59. Example: `?sort=nickname&dir=asc`. An unrecognised `sort`, `dir`, or `filter` value is rejected with 400 by the Zod querystring schema (`?sort=bogus` → 400). Optional `?q=` filter (unchanged): `q` is normalized with `normalizePlayerName` (clan tags stripped) and matched as a substring against `canonical_name_normalized` and historic `player_name_history.name_normalized` (so a player is found by a past nickname without its clan tag), or exactly against `steam_id64` (compared as `bigint`, only for a digit query) / `eos_id`; `%` and `_` in `q` match literally. Substring matches use the `pg_trgm` GIN indexes `players_canonical_name_trgm_idx` / `player_name_history_name_trgm_idx`. | `player:view` |
| GET | `/api/v1/players/:steamId` | Full detail with name history; IP history is gated by `player:view_ips` (returned as empty array + `ips_visible:false` otherwise). `player` also carries the INT-1 Steam snapshot: `avatar_url`, `persona_name`, `profile_visibility`, `steam_account_created_at`, `vac_banned`, `vac_ban_count`, `game_ban_count`, `days_since_last_ban`, `owns_squad`, `steam_playtime_minutes`, `steam_checked_at` — all null/`false`/`0` until a refresh has run. | `player:view` |
| POST | `/api/v1/players/:playerId/steam-refresh` | INT-1 (#76) on-demand Steam Web API enrichment for one player: reads `GetPlayerSummaries` + `GetPlayerBans` + `GetOwnedGames` (appid `393380`), stores the snapshot on `players` and returns it in snake_case. Reads go through the shared `@squad/steam-api` Redis caches (profile 1 h, bans 6 h, ownership 24 h), also used by `worker-steam-refresh`, so repeated refreshes do not burn Steam quota. Writes are all-or-nothing. Errors: 404 `player_not_found`, 409 `no_steam_id` (player has no `steam_id64`), 503 `steam_api_key_missing` (`STEAM_API_KEY` unset — no outbound request is made), 502 `steam_api_error` (Steam answered non-OK; nothing is written). Audit: `player.steam_refresh` on target type `player`. | `player:view` |
| GET | `/api/v1/players/:playerId/external-bans` | External-ban records grouped by source for the player card, including active/permanent status. | panel access |
| POST | `/api/v1/players/:playerId/external-bans/:externalBanId/local-ban` | Sends `AdminBan` to the selected server for an active external-ban match. Body: `{ server_id, reason, ban_length }`. Writes moderation history, audit, and `moderation.ban`; rejects mismatched/inactive records and unavailable RCON without writing the ledger, and answers 409 `already_banned_locally` when an active, non-reverted ban for the same external record already exists on that server. | panel access + Squad `ban` |
| GET | `/api/v1/players/:playerId/dossier` | DOSSIER-5 consolidated dossier: one payload with `skill` + `kd_trend`, both over the same seed-free matches (`matches.is_seed = false` — a warm-up round is not game statistics; outcome rules as in `/matches` for the player; `kd_trend` entries are `[{ month, kills, deaths }]` grouped from those very matches, so the chart cannot disagree with the summary), `weapons` (top `weaponsLimit`, default 20, max 100) + `weapons_total`, `vehicles` + `vehicle_kills` (LEFT-JOIN-enriched from `vehicle_catalog` with `name_en`/`name_ru`/`vehicle_class`; uncatalogued asset ids get `unlocalized: true` + null names), and `kits` from `player_kit_time`; `vehicles` and `vehicle_kills` return at most 100 rows each. `skill.online_seconds` is the time on the servers over the same window — the sum of the month rows' `online_seconds` without the `matches_played > 0` filter the trend applies, so a month spent seeding still counts. Query: `?from=&to=`, `serverId=<uuid\|all>` (default `all`), `weaponsLimit=`. Caveat: `serverId=<uuid>` filters only `kits` and `skill`/`kd_trend` — the weapon/vehicle aggregate tables carry no server dimension and always report lifetime totals (`period: "all"`). `damage`/`damage_dealt` serialize as `null`, never 0; a player without history → 200 with zeros/empty arrays. 404 `player_not_found` for an unknown id; cached 60 s (`x-cache: hit\|miss`). | `combat:view` (own dossier exempt) |
| GET | `/api/v1/players/:playerId/discord` | DISCORD-4 read model for the player-card "Discord" block. Returns `{ linked, discord_user_id, discord_username, linked_at }` (all-null when unlinked). This is the **only** surface that serves `discord_user_id`; no `public-*` route may select `player_discord_links` (guarded by `apps/api/test/security/discord-link-public-leak.test.ts`). | `player:view` |
| DELETE | `/api/v1/players/me/discord/link` | DISCORD-4 self-service unlink of the caller's own link. 404 `not_linked` when absent. Audit: `integration.discord.unlink`. | session |
| DELETE | `/api/v1/players/:playerId/discord/link` | DISCORD-4 forced unlink of another player's link. Gated on the `can_assign_roles` role flag (403 `forbidden`), not on a catalogue key. 404 `not_linked` when absent. Audit: `integration.discord.unlink`. | `can_assign_roles` |
| GET | `/api/v1/players/:steamId/role` | Returns current role or `{role: null}`. Single-role model — each player has at most one panel role. | `user:view` |
| PUT | `/api/v1/players/:steamId/role` | Assign or clear a role. Body: `{role_id: uuid \| null}`. 404 `role_not_found` if the role UUID doesn't exist. 409 `cannot_remove_last_owner` when the change would leave zero Owners. Invalidates the player's permission cache. Audit: `player.role.assign`. | `user:manage_roles` |

## Map auto-selection (`/map-vote`)

GAME-1 (#80). Panel-side layer auto-selection: no `.cfg` is written anywhere — the scheduler tick applies the pick over RCON with `AdminSetNextLayer`. Settings live in `server_settings.map_vote_*`, the pool in `map_vote_candidates`, the applied picks in `map_vote_picks`. Reads need `panelAccess`; writes need the `changemap` squad permission and are audited.

One invariant holds on every write: auto-selection never stays on over a pool without an enabled candidate, because the scheduler would skip every pick silently. `PUT .../settings` (turning it on) and `PUT .../candidates` (leaving no enabled candidate while it is on) answer 409 `no_enabled_candidates`; a version restore that would end that way comes back with auto-selection off and says so in `auto_pick_disabled`.

Every save is additionally versioned into **`config_versions` under the filename `map-vote.json`** — the same table, chain, author columns and sha256 the config editor uses, so a change to the screen is reviewable exactly like a change to a `.cfg`. The filename is deliberately not in `ALLOWED_CONFIG_FILES`, so `/configs` never lists, edits or drift-sweeps it. An unchanged save writes no row.

| Method | Path | Purpose | Permissions |
|---|---|---|---|
| GET | `/api/v1/servers/:serverId/map-vote/versions` | Version list, newest first (`limit` 1..100, default 20). Returns `{ filename, can_restore, versions[] }` with `id`, `sha256`, `parent_version_id`, `author`, `message`, `created_at`. | `panelAccess` |
| GET | `/api/v1/servers/:serverId/map-vote/versions/:versionId` | One version: raw `content` plus the parsed `snapshot` (`null` when unreadable). 404 `version_not_found` for another server's or another file's id. | `panelAccess` |
| POST | `/api/v1/servers/:serverId/map-vote/versions/:versionId/restore` | Restores settings + pool from that version and records the rollback as a new version. 409 `unknown_layers_in_version` (with `layers`) when a candidate left the layer catalog; repeat with `{ drop_unknown_layers: true }` to restore the rest. Returns `{ ok, count, dropped_layers, auto_pick_disabled }`; `auto_pick_disabled: true` means the restored pool has no enabled candidate, so the version's auto-selection flag was not applied. 422 `version_unreadable`. Audit: `server.map_vote.restore`. | Squad `changemap` |

The screen's own behaviour and what each field changes is documented in [web flows](../web/flows.md#map-auto-vote-serversidmap-vote).

## Bulk moderation

MOD-4 (#61) applies one warn/kick/ban to a set of players picked from the live
roster in a single request, reusing MOD-2's
[`lib/moderation-enforce.ts`](../../../apps/api/src/lib/moderation-enforce.ts)
pipeline per target.

**Partial failure is the normal case, and the semantics are fixed as
non-transactional.** Half of each target's effect leaves the process (an RCON
command executed on the game server) and Squad exposes no inverse command, so a
rollback could only ever undo the ledger rows — leaving players banned in game
with no record. Instead:

- Each target's `moderation_actions` row is written immediately after its RCON
  command is confirmed, before the loop advances — an action applied in game is
  never left without a ledger row.
- A failed target is recorded in `results[]` and the loop continues; the
  response stays `200` and is never a whole-request `502`.
- Every row of one request shares a `bulk_group` uuidv7 in
  `moderation_actions.context` (alongside `bulk_size` and `bulk_index`) and in
  the audit rows' `context`.
- Time budget: 25 s wall clock for the whole loop, because each target costs one
  worker-rcon round trip with a 4 s default timeout. Targets not reached inside
  the budget come back as `bulk_deadline_exceeded` without being attempted, and
  the partial result is still returned.

Per-target `results[].error` values: `player_not_found`,
`target_identity_missing`, `eos_missing` / `steam_missing` (a forced
`ban_subject` the target does not hold), `ip_missing` (`ban_subject='ip'` with
no `last_known_ip`), `target_offline` (warn/kick and rule bans — `AdminBan`
accepts an offline SteamID64), `rcon_failed` (with the worker outcome in
`detail`), `bulk_deadline_exceeded`.

| Method | Path | Purpose | Permissions |
|---|---|---|---|
| POST | `/api/v1/moderation-actions/bulk` | Bulk warn/kick/ban. Body: `{ server_id, action_type: 'warn'\|'kick'\|'ban', player_ids (1..50 uuid, deduplicated), reason (1..300), ban_length? (default `'0'` = permanent; `<n>` days or `<n><unit>`, and a zero amount with a unit such as `0h` is refused with 400 — permanent is only the bare `0`), ban_subject? ('account'\|'eos'\|'steam'\|'nick'\|'ip', default `'account'`, ban only), confirm_bulk: true }`. `confirm_bulk` must be the literal `true` — the server half of the UI's double confirmation. `ban_subject` picks what a ban binds to (BANIP-1): `account`/`eos`/`steam` go through `AdminBan` (auto picks EOS, else SteamID64); `nick`/`ip` cannot live in `Bans.cfg`, so they create a `banned_name_rules`/`banned_ip_rules` row plus an immediate `AdminKick` and ledger as `name_ban`/`ip_ban` — the "до смены ника" bans enforced by log-ingest on every connect. Returns `{ bulk_group, action_type, ban_subject, server_id, requested, applied, failed, results: [{ player_id, status, moderation_action_id?, error?, detail? }] }`. Audit `moderation.bulk_action`: one row per target reached through RCON (`target_type='player'`) plus one summary row naming every target (`target_type='server'`). 404 `server_not_found`. | panel access + `mod:warn` / `mod:kick` / `mod:ban_temp` / `mod:ban_perm` (the key is chosen from `action_type`, `ban_subject` and `ban_length`; rule bans only ever kick, so `mod:ban_temp` gates them) |
| GET | `/api/v1/players/:playerId/moderation-actions` | Per-player moderation ledger, newest first. Query: `limit` (1..200, default 50), `action_type`, `server_id`, `cursor` (id of the last row of the previous page), `active_bans=true` (only `ban`/`name_ban`/`ip_ban` rows that are not reverted — the player card uses it to find the ban to lift without paging through newer warns and kicks). | `player:view` |

## Banned IP rules (BANIP-1)

The IP counterpart of `banned_name_rules`: active rows in `banned_ip_rules`
make worker-log-ingest kick any connector whose `player.connected` IP is
covered — the "до смены IP" ban selected via `ban_subject='ip'` above, plus
standalone operator-managed CIDR blocks. `pattern` accepts a bare IPv4/IPv6
literal or CIDR (`203.0.113.0/24`); matching is bigint range math in
`shared-config/banned-ips.ts`. Unbanning a `name_ban`/`ip_ban` ledger row via
`/api/v1/moderation-actions/:id/revert` deactivates the backing rule.

| Method | Path | Purpose | Permissions |
|---|---|---|---|
| GET | `/api/v1/banned-ips?search=&is_active=&page=&page_size=` | Paginated rules with author name and hit counters; `can_mutate` mirrors the caller's ban permission. | panel access |
| POST | `/api/v1/banned-ips` | Create `{ pattern, reason?, is_active? }` → `201 rule`. 422 `invalid_pattern`, 409 `rule_already_exists`. | Squad `ban` |
| PATCH | `/api/v1/banned-ips/:id` | `{ reason?, is_active? }`; re-activating a duplicate pattern is still a 409. | Squad `ban` |
| DELETE | `/api/v1/banned-ips/:id` | Delete a rule. | Squad `ban` |

## Whitelist applications

WL-3 (#67) public application portal + panel approval. The public half is
unauthenticated and rate limited; anyone can read whether the portal is open and
submit one **pending** application per SteamID64 (a partial-unique index enforces
the single-pending rule). Approving grants the resolved role to the matching
`players` row, time-bounded via `players.role_expires_at` — the existing
`worker-role-expirer` (VIPSUB-1) clears it automatically when the term lapses,
and the grant fans out to every active server's `Admins.cfg` via the durable
outbox. WL-3 adds no new expiry mechanic.

| Method | Path | Purpose | Permissions |
|---|---|---|---|
| GET | `/api/v1/public/whitelist/settings` | Portal open/closed flag `{ enabled }`. Rate limit 60/min. | none (public) |
| POST | `/api/v1/public/whitelist/applications` | Submit an application for the **signed-in Steam account** (a `self_service` session from `/api/v1/auth/steam/login` is enough). Body: `{ body (1..2000), contact? (≤128), steam_id64? }` — the SteamID64 is taken from the session; an explicit `steam_id64` must match it. `401 steam_login_required` without a session, `403 steam_id_mismatch` / `steam_account_required`, `404 applications_disabled` when closed, `409 application_already_pending` on a duplicate pending SteamID64; else `201 {id, status:'pending'}`. Audit `whitelist.application.create` with the applicant as actor. Rate limit 5/hour. | Steam session (public route, `selfService`) |
| GET | `/api/v1/whitelist/applications?status=&page=&page_size=` | Paginated review queue (newest first), joined to player/role/reviewer names. | `whitelist:view` |
| GET | `/api/v1/whitelist/applications/settings` | Panel view of `{ enabled, default_days }`. | `whitelist:view` |
| PUT | `/api/v1/whitelist/applications/settings` | Set `{ enabled, default_days (1..3650 \| null) }` (null = permanent grants). Audit `whitelist.application.settings.update`. | `whitelist:edit` |
| PATCH | `/api/v1/whitelist/applications/:id` | Approve or reject. Body: `{ status:'approved'\|'rejected', review_note?, role_id?, expires_at? }`. Approve resolves the role as `role_id ?? requested_role_id ?? whitelist_role_id`, never grants the Owner role or demotes an Owner applicant, and — without `user:manage_roles` — grants only the configured whitelist role and only to an applicant holding no other role; computes the term as `expires_at ?? now+default_days` (null = permanent), grants + fans out in one transaction, and invalidates the permission cache. Errors: `404 application_not_found`/`player_not_found`/`role_not_found`, `409 application_not_pending` (also for the losing side of two concurrent decisions — the status flip and the role grant share one transaction) /`whitelist_role_not_configured`, `400 role_expiry_must_be_future`, `403 self_approval_forbidden`/`owner_assignment_forbidden`/`role_assignment_forbidden`, `409 owner_role_protected`. Both branches audit `whitelist.application.review`. | `whitelist:edit` |

## Ban appeals (MOD-5, #62)

Player-facing appeal portal plus the panel review queue. Submitting requires
proof that the caller owns the appealed account (#40, finding #234): the player
signs in through Steam OpenID (`/api/v1/auth/steam/login?return_to=%2Fappeal`
brings them back to the portal; a banned player without a panel role gets a
`self_service` session) and the appeal is filed for that login's SteamID64.
The submit route is `config.selfService: true` with a declarative rate limit
and self-audits through an explicit `writeAuditEntry` with the verified player
as a `steam` actor. Before this, the portal accepted any SteamID64 anonymously,
so anyone could open an appeal in a victim's name, keep its tracking token,
block the victim's own appeal with `409` and burn their daily quota.

Submitting answers `201` whether or not the player holds an active ban, so the
portal does not reveal ban state, and `409 appeal_already_open` only ever
reaches the account's owner. The status route stays **anonymous** (the tracking
token is the credential) and answers one `404 appeal_not_found` for both an
unknown and somebody else's token.

Approving an appeal **is an unban**: it reuses the MOD-2 (#59) revert path
(`unbanPlayerOnServer` in `routes/moderation-actions.ts`) once per server the
appellant is banned on — `Bans.cfg` line removal, `moderation_actions.reverted_at`
/`reverted_by`, an `unban` ledger row and the `moderation.unban` EVT-1 envelope
that `discord-notify` renders with the existing `unban` template. Because
`GET /api/v1/public/banlist` reads that ledger, an approved appeal also drops the
player out of outbound ban federation. The `mod:unban` gate is the catalogue key
MOD-2 put behind the role's live-Squad `ban` permission, so a panel user who may
not ban may not lift a ban through an appeal either.

| Method | Path | Purpose | Permissions |
|---|---|---|---|
| POST | `/api/v1/public/appeals` | Submit an appeal for the signed-in Steam account. Body: `{ steam_id64? (17 digits, must equal the login), body (20..4000), contact? (≤200), moderation_action_id? }`. `201 {id, number, status:'pending', tracking_token}` — the token is returned **once** and is the applicant's only handle. `401` without a session, `403 steam_id_mismatch` when `steam_id64` names another account, `403 steam_login_required` for a session without a SteamID64, `409 appeal_already_open` (partial-unique index on `steam_id64` while `pending`/`in_review`), `429 rate_limited`, `503 rate_limit_unavailable` when Redis cannot count the submission (the daily counters fail closed). Anti-abuse: `@fastify/rate-limit` 5/hour plus daily Redis counters `appeal-rl:ip:<ip>` (10/day) and `appeal-rl:steam:<id>` (3/day, counted for the verified account only), each incremented and given its TTL in one `MULTI` (`lib/fixed-window-rate-limit.ts`). Audit `appeal.create` (`actor_kind='steam'`, the verified player). | Steam login (panel or `self_service` session) |
| GET | `/api/v1/public/appeals/:token` | Applicant status page data. Returns exactly `{ number, status, created_at, decided_at, decision_note }` — never `internal_note`, `contact`, `player_id`, `steam_id64`, `moderation_action_id` or `submitter_ip`. `404 appeal_not_found`. Rate limit 60/min. | none (public) |
| GET | `/api/v1/appeals?status=&player_id=&page=&page_size=` | Paginated review queue (newest first), joined to the appellant, the appealed ban and the handler. | `mod:unban` |
| GET | `/api/v1/appeals/:id` | One appeal card. `404 appeal_not_found`. | `mod:unban` |
| PATCH | `/api/v1/appeals/:id` | Move status. Body: `{ status:'in_review'\|'approved'\|'rejected', decision_note? (≤2000), internal_note? (≤2000) }`. Transitions: `pending → in_review\|approved\|rejected`, `in_review → approved\|rejected`. Approving reverts every active ban of the appellant, one unban per server; bans whose server was deleted (`server_id` NULL) are reverted in the ledger with one server-less `unban` row. The transition is claimed with a compare-and-set on the current status, so of two concurrent decisions only one succeeds; on `bans_cfg_conflict` or `bans_cfg_unavailable` the appeal returns to its previous status. Returns `{ appeal, revert: { reverted_action_ids, unban_action_ids, removed_lines } \| null }`. Errors: `404 appeal_not_found`, `409 appeal_already_decided`, `409 appeal_status_changed` (another moderator moved it first, not to a final status), `400 invalid_transition`, `409 { error: 'bans_cfg_conflict', partial_revert }`, `502 { error: 'bans_cfg_unavailable', partial_revert }` (the bridge could not read `Bans.cfg`). Servers are unbanned one by one; on either failure the servers before it stay unbanned, `partial_revert` lists them (`null` when none) and `appeal.unban_partial` is audited with their ids and `conflict_server_id`, while the appeal stays open for a retry. Every transition audits `appeal.status_change` with before/after snapshots, one row per request; an approval names the reverted bans (`reverted_action_ids`, `unban_action_ids`) in that row's context. Denied and rejected attempts are audited too. | `mod:unban` |

## Audit

| Method | Path | Purpose | Permissions |
|---|---|---|---|
| GET | `/api/v1/audit?page=&page_size=&cursor=` | Newest-first list (`page_size` default 50, max 200). Returns `{ items, total, total_is_estimate, page, page_size, next_cursor }`. Two pagination modes: `page` (OFFSET, kept for compatibility; `(page - 1) * page_size` above 100 000 answers 400, use `cursor`) or `cursor` = a previous `next_cursor` (keyset `id < cursor`, no OFFSET scan; `page` is then ignored). `next_cursor` is the last item's `id` when more rows follow, else `null`. `total` counts the whole log exactly up to 10 000 rows (`AUDIT_EXACT_COUNT_CAP`); a larger log reports the `pg_class.reltuples` estimate (never below the cap) with `total_is_estimate: true`, so the 4–6 s polls do not scan the append-only table. The result (`{ total, isEstimate }`) is cached in Redis under `audit:list:total` (30 s TTL) together with the newest `audit_log.id` it was counted at, and shared by every caller and page (the list takes no filters, so there is a single total); the entry is served only while that id is still the newest, so a new audit row makes the next request count again and `total` is never stale, while `items` are always read live. A Redis failure only skips the cache. `id` is stringified bigserial. `actor_ip` is `null` unless the caller also holds `player:view_ips`. | `audit:view` |

## Host

| Method | Path | Purpose | Permissions |
|---|---|---|---|
| GET | `/api/v1/host/info` | `bridge.host_info` snapshot. | `host:view` |
| GET | `/api/v1/host/metrics` | `bridge.host_metrics` (live sample). | `host:metrics` |
| GET | `/api/v1/host/metrics/history?seconds=<≤86400>` | 24 h history from the `host:metrics` Redis Stream populated by [`worker-metrics-sampler`](../workers/metrics-sampler/README.md). Returns `{ts: number[], v: number[][]}` packed for the [`MetricHistoryChart`](../web/README.md#components). | `host:metrics` |
| GET | `/api/v1/host/disk-usage` | `bridge.panel_disk_usage` snapshot (cached 5 min by the bridge) plus two derived percentages: `panel_pct = total_panel_bytes / host_total_bytes * 100` and `other_pct = max(0, host_used_bytes / host_total_bytes * 100 - panel_pct)`. Both clamp to `0` when `host_total_bytes <= 0`. Response shape is `PanelDiskUsage` (see [`bridge-client/api.md`](../bridge-client/api.md)) with `panel_pct` and `other_pct` appended. Optional `?refresh=1` (Zod-coerced boolean) forwards `{ force: true }` to `bridge.panelDiskUsage`, which skips the 5-min cache and re-runs the `du -sb` / `docker system df` / `statvfs` probes. The bridge still writes the fresh value back into its cache, so subsequent non-force calls benefit immediately. No API-side cache; no audit. | `host:view` |
| GET | `/api/v1/host/bridge-status` | Bridge ping with round-trip latency. Always 200 (no permissions); response carries `connected: true|false`. | none |
| POST | `/api/v1/host/restart` | `bridge.host_agent_restart`. Treats post-call EPIPE/ECONNRESET as success because the socket dies during restart. | `host:bridge_control` |

## Depot

| Method | Path | Purpose | Permissions |
|---|---|---|---|
| GET | `/api/v1/depot` | Volume populated? + `build_id` parsed from `appmanifest_403240.acf` + `last_update` JSON from Redis. | `server:view` |
| POST | `/api/v1/depot/update` | Kicks off `bridge.depot_update` in the background, optionally stopping the given `server_ids` first and restarting them after (best-effort; a stopped server is always restarted even if the update itself fails). Sets `depot:updating` lock; concurrent calls (including `POST /api/v1/servers/:id/update` above) return `{status:'already_in_progress'}`. Streams output to `depot:progress` Redis Stream via [`lib/depot-progress.ts`](../../../apps/api/src/lib/depot-progress.ts). | `server:install` |
| WS | `/api/v1/depot/progress/ws` | Replays last 500 entries from `depot:progress`, sends `{backfill_complete:true}`, then tails live. Multiple tabs — and both `/servers/:id/update` and `/depot/update` triggers — can subscribe to the same update. On the underlying `bridge.depot_update` finishing (success or failure), a terminal `{done:true, final:'done'|'error', error?}` frame is written to the stream and forwarded; a client that connects between the run's end and the next one starts gets this synthesized immediately from `depot:last_update` instead of blocking. Consumers must ignore any `done` frame seen *before* `backfill_complete` — it belongs to a previous, already-finished run replayed as history, not the one just triggered. Runs its own blocking `XREAD` on a `redis.duplicate()`-ed connection per WebSocket (not the shared `app.redis`), since a blocking command on the shared client would queue every other route's Redis command behind it for up to 5 s at a time. Those connections are capped at 4 sockets per caller and 32 per API process: past that the socket gets `{error:'too_many_streams'}` and closes with code 1013 (#1298). | `server:view` |

## Connector logs (panel-wide)

Aggregated logs from every panel component (api, workers, bridge events, depot/install steps) are streamed to the `panel:logs` Redis Stream via [`packages/shared-config/src/log-stream-sink.ts`](../../../packages/shared-config/src/log-stream-sink.ts) as a pino multistream sink. Encoding/decoding helpers live in [`log-stream.ts`](../../../packages/shared-config/src/log-stream.ts).

| Method | Path | Purpose | Permissions |
|---|---|---|---|
| GET | `/api/v1/logs?src=&lvl=&srv=&q=&before=&after=&limit=` | Cursor-paginated read from `panel:logs`. Filters: `src` is comma-separated source codes (`B/R/L/W/D/I/A/C` for bridge/rcon/log-ingest/worker/depot/install/api/config-sync — derived from `LOG_SOURCES` in `log-stream.ts`), `lvl` minimum level (`debug|info|warn|error`), `srv` server uuid, `q` substring of `msg`, `before`/`after` Redis stream IDs (`<ms>-<seq>`), `limit` (≤2000, default 500) matches. Filters run while scanning: the route reads the stream in chunks until `limit` matches or 20 000 scanned entries. Response `{ entries (newest-first), newest_scanned_id, oldest_scanned_id }`; a live tail advances `after` to `newest_scanned_id` even when `entries` is empty, so filtered-out runs are never re-read. | `host:view` |
| GET | `/api/v1/logs/export` | Streamed `Content-Encoding: gzip` `text/plain` bundle for off-host triage. Sections in order: `BRIDGE`, `RCON server "<name>" (<uuid>)` × N, `LOG-INGEST server "<name>" (<uuid>)` × N, `WORKERS`, `DEPOT / INSTALL`, `API`, `HOST METRICS 24h (CSV)` (`ts_iso,cpu_pct,ram_used,disk_used,rx_bps,tx_bps,la1,la5,la15`), `AUDIT (last 24h)` (capped at 50 000 rows; truncation marker emitted if hit), `SQUAD GAME LOGS server "<name>" (<uuid>)` × N (one-shot tail of `bridge.container_logs_follow squad-<uuid>` raced against a 1500 ms deadline). Filename `panel-logs-<iso>.txt.gz`. Optional query `src`, `lvl`, `srv`, `q` (same meaning and validation as `GET /api/v1/logs`) filter the panel-log sections; `srv` also limits the per-server sections. Audited as `logs.export` (resource `panel_logs`, filter in the context). | `host:view` + `host:metrics` + `audit:view` + `server:download_logs` |

## Health and metrics (no auth)

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Liveness — DB + Redis ping. |
| GET | `/ready` | Readiness — also requires bridge ping success. |
| GET | `/metrics` | Prometheus metrics from `@prometheus-io/client`, labelled by route template (unmatched requests share `__unmatched__`). **Exception to this table: requires `host:metrics`** and is not routed by Caddy (#9). |
| GET | `/api/v1/health/workers` | Per-worker `worker:heartbeat:{name}` aggregate (alive / age_ms / details). |
| GET | `/api/v1/health/reconciler` | Status-reconciler diagnostics — `last_tick_at`, `last_tick_duration_ms`, `last_tick_servers_inspected`, `consecutive_tick_errors`, `stuck_servers[]` (rows in `starting`/`stopping`/`installing` with `updated_at` older than 90 s — `{id, status, updated_at, age_ms}`), `bridge_failures_by_server` (per-id consecutive `container_inspect` failures), and a derived `healthy` boolean (true ⇔ last tick within 12 s, no consecutive errors, no stuck rows). Unauthenticated, no permission gate — same threat model as `/health`. |

## Decorations

Plugins decorate the Fastify instance and `FastifyRequest` so route handlers can reach shared infra without imports. The full type augmentation lives in [`apps/api/src/plugins/types.ts`](../../../apps/api/src/plugins/types.ts) and [`apps/api/src/lib/diag.ts`](../../../apps/api/src/lib/diag.ts).

| Decoration | Type | Source | Purpose |
|---|---|---|---|
| `app.db` | `DatabaseClient` | [`plugins/database.ts`](../../../apps/api/src/plugins/database.ts) | Drizzle client. |
| `app.redis` | `Redis` (ioredis) | [`plugins/redis.ts`](../../../apps/api/src/plugins/redis.ts) | Singleton ioredis. |
| `app.bridge` / `app.makeBridgeClient()` | `BridgeClient` / `() => BridgeClient` | [`plugins/bridge.ts`](../../../apps/api/src/plugins/bridge.ts) | Shared host-bridge RPC client and per-WebSocket factory. |
| `app.diag` | `Diag` (`{ emit(ev): Promise<void> }`) | [`lib/diag.ts`](../../../apps/api/src/lib/diag.ts) | Module-side diagnostic emitter. Pushes to Redis Stream `diag:queue`. See [`@squad/diag` API](../diag/api.md). |
| `request.diag` | `Diag` | [`lib/diag.ts`](../../../apps/api/src/lib/diag.ts) | Per-request wrapper that auto-injects `requestId = req.id` into every emitted event unless the caller already set `requestId`. Set by an `onRequest` hook. |
| `request.requestId` | `string` | [`plugins/request-context.ts`](../../../apps/api/src/plugins/request-context.ts) | UUIDv7 (or `x-request-id` header passthrough), echoed back as `x-request-id` response header. |
| `request.user` / `request.session` / `request.apiTokenId` | see [`plugins/types.ts`](../../../apps/api/src/plugins/types.ts) | [`plugins/auth.ts`](../../../apps/api/src/plugins/auth.ts) | Authenticated identity (cookie session or API token). |
| `app.encryptionKey` | `Buffer` (32 B) | server bootstrap | Symmetric key for `crypto.ts`. |
| `app.config` | `AppConfig` | server bootstrap | Validated env. |
| `app.statusReconciler` | reconciler stats handle | [`plugins/status-reconciler.ts`](../../../apps/api/src/plugins/status-reconciler.ts) | Polls `container_inspect_batch` every 4 s (settled `stopped`/`ready` rows every 30 s). |

The diag decoration is registered in [`server.ts`](../../../apps/api/src/server.ts) immediately after `redisPlugin` so it sees a live ioredis connection. Inside route handlers prefer `req.diag.emit(...)` so the request id is threaded automatically; module-level code (plugins, workers reused inside the API) may call `app.diag.emit(...)` directly with an explicit `requestId` or none.

Example handler usage:

```ts
app.post('/some-route', { config: { permissions: ['server:start'], audit: { action: 'server.start', resource: 'server' } } }, async (req, reply) => {
  await req.diag.emit({ component: 'api', kind: 'server.start.requested', severity: 'info', serverId, message: 'start requested' });
  // ...
});
```

### Lifecycle event kinds emitted by API routes

Server-lifecycle routes emit a fixed set of `server.*` diag events into the `diag:queue` Redis Stream. Each event carries `component='api'`, the affected `serverId`, the requesting `actorSteamId64` (if authenticated), and a `requestId` threaded from `req.id`. Source files are listed for traceability — they are the source of truth for ordering and payload shape.

| Route | Source | Kinds emitted (in order on the success path) |
|---|---|---|
| `POST /servers/:id/install` | [`routes/server-install.ts`](../../../apps/api/src/routes/server-install.ts) | `server.install.requested` → `server.install.depot_seed` → `server.install.ufw_rule` (×4, one per port) → `server.install.container_run` → `server.install.verify` → `server.install.done`. Failures emit `server.install.failed` with `payload.stage` + `payload.errorMessage`; ufw step emits `severity: 'error'` per failed rule. |
| `POST /servers/:id/start` | [`routes/servers/start.ts`](../../../apps/api/src/routes/servers/start.ts) | `server.start.requested` → `server.start.done` (`payload.container_id`, `durationMs`). On failure emits `server.start.failed`. |
| `POST /servers/:id/stop` | [`routes/servers/stop.ts`](../../../apps/api/src/routes/servers/stop.ts) | Sets Redis key `stop:requested:{server_id}` (TTL 300 s) at request time so the reconciler can distinguish requested-vs-unexpected exits. Then: `server.stop.requested` → `server.stop.broadcast` (worker-rcon/direct RCON `AdminBroadcast`) → `server.stop.end_match` (worker-rcon/direct RCON `AdminEndMatch`) → `server.stop.container_stop` (bridge `containerStop`) → `server.stop.done`. RCON sub-steps emit `severity: 'error'` with `payload.ok=false`, `payload.via`, and optional `payload.requestId` if the RCON command fails (the stop continues). The reconciler — not this route — emits `server.stop.reconciler_confirmed` once Docker reports `Status=exited`. |
| `DELETE /servers/:id` (soft-delete) | [`routes/servers/registry.ts`](../../../apps/api/src/routes/servers/registry.ts) | `server.soft_delete.requested` → `server.soft_delete.done` (`payload.backup_id`, `files_backed_up`, `durationMs`). On failure emits `server.soft_delete.failed`. |
| `POST /servers/archive/:id/restore` | [`routes/server-archive.ts`](../../../apps/api/src/routes/server-archive.ts) | `server.restore.requested` (carries old archive id as `serverId`) → `server.restore.done` (carries new server id as `serverId`, `payload.archive_id` + `new_server_id`). |

`payload.durationMs` is wall-clock duration of the immediate phase; `totalDurationMs` (on `done`/`failed`) is the duration of the entire route handler.

### Lifecycle event kinds emitted by the status reconciler

The reconciler ([`plugins/status-reconciler.ts`](../../../apps/api/src/plugins/status-reconciler.ts)) emits its own diag events on every observed `running → stopped` transition. Each event carries `component='reconciler'` and the affected `serverId`. The reconciler does **not** thread an `actorSteamId64` because it runs out-of-band of any HTTP request.

| Kind | When | `severity` | Payload |
|---|---|---|---|
| `container.exited` | Reconciler observed Docker `Status=exited` AND the Redis fence `stop:requested:{server_id}` was present (planned stop). | `info` if `exit_code === 0`, else `error`. | `{ exit_code, oom_killed, signal, finished_at, started_at }`. `signal` is the Docker `State.Error` string (e.g. `"signal: killed"`) or `null`. `oom_killed` defaults to `false` when the bridge omits the field. |
| `container.unexpected_exit` | Reconciler observed Docker `Status=exited` AND no fence (process crash, OOM kill, manual `docker stop` outside the panel). | `info` if `exit_code === 0`, else `error`. | Same shape as `container.exited`. |
| `server.stop.reconciler_confirmed` | Cap-off emitted right after `container.exited` when the fence was found — proves the panel-initiated stop completed end-to-end. | `info` | `{ exit_code }` |

The reconciler does **not** consume the fence on observation; it leaves it to expire naturally at TTL 300 s. The next `POST /servers/:id/stop` resets the TTL, so a stop→start→stop cycle within 5 min still produces correct `container.exited` (vs `container.unexpected_exit`) classification.

### Bridge listener event kinds

The bridge plugin ([`apps/api/src/plugins/bridge.ts`](../../../apps/api/src/plugins/bridge.ts)) attaches four listeners to the singleton `BridgeClient` and translates each `BridgeClient` event into a diag emit. All four events carry `component='api'`, no `serverId` (the bridge connection is process-global, not per-server), and no `actorSteamId64`. Listener-side `app.diag.emit` rejections are swallowed via `.catch(() => undefined)` so a Redis hiccup never propagates back into the bridge layer. The underlying `BridgeClient` event surface is documented in [`docs/components/bridge-client/api.md`](../bridge-client/api.md#events).

| Kind | When | `severity` | Payload |
|---|---|---|---|
| `bridge.client.connected` | First successful `ping()` response on a freshly-opened socket. Fires at most once per socket lifetime. | `info` | `{ rttMs, version, hostname }` |
| `bridge.client.disconnected` | Underlying socket closed/errored, or `BridgeClient.close()` called on a previously-connected client. Fires only if a `bridge.client.connected` was previously emitted for that socket. | `error` | `{ reason }` where `reason ∈ { 'socket-error', 'socket-closed', 'frame-decode-error', 'client-closed' }` |
| `bridge.rpc.error` | Any RPC response with `ok: false` (path/image allowlist violation, runtime error, etc.). | `warn` | `{ method, code, message }` mirrors the `BridgeError` thrown to the caller. |
| `bridge.rtt.outlier` | Successful `ping` where `rttMs > 50`, at most once per 60 s. Other methods are ignored: their `rtt` is the operation's duration, not network latency. Threshold and window are fixed in `apps/api/src/plugins/bridge.ts` (`RTT_OUTLIER_THRESHOLD_MS`, `RTT_OUTLIER_THROTTLE_MS`). | `warn` | `{ rttMs, thresholdMs, method }` |

### Connector listener event kinds

The redis plugin ([`apps/api/src/plugins/redis.ts`](../../../apps/api/src/plugins/redis.ts)) attaches three listeners to the singleton `ioredis` client and translates each into a diag emit. The db-health plugin ([`apps/api/src/plugins/db-health.ts`](../../../apps/api/src/plugins/db-health.ts)) runs a 30 s `SELECT 1` loop and emits on transitions. All five kinds carry `component='api'`, no `serverId`, no `actorSteamId64`. Listener-side `app.diag?.emit(...)` rejections are swallowed via `.catch(() => undefined)` (redis listeners) and never thrown out of the tick (db-health) so a Redis hiccup never propagates back into the connector layer. The redis plugin is registered BEFORE the diag plugin, so it uses optional chaining (`app.diag?.emit`) — the diag handle binds at emit time, not at listener registration.

| Kind | When | `severity` | Payload |
|---|---|---|---|
| `redis.ping.fail` | First ioredis `error` event of an outage (connection refused, READONLY, socket reset, etc.). Later errors are silent until `ready` ends the outage. | `error` | `{ err }` — the error message string. |
| `redis.reconnect.attempt` | First ioredis `reconnecting` event of an outage (the retry-strategy is about to re-dial). Later attempts are silent until `ready`. | `warn` | `{ delayMs }` — the backoff delay in milliseconds the retry-strategy chose. |
| `redis.reconnect.success` | ioredis `ready` event fires AFTER a prior `error`. The first `ready` of clean startup is silent. The internal `redisDown` flag is reset to `false` on each successful re-arm. | `info` | `{}` |
| `pg.ping.fail` | The 30 s `SELECT 1` health-check throws (postgres-js wraps connection refused / timeout / query error). Fires on every failed tick. | `error` | `{ err }` — the error message string. |
| `pg.ping.ok` | First successful `SELECT 1` AFTER a prior `pg.ping.fail`. Subsequent OK ticks are silent until the next failure. Clean startup is silent. | `info` | `{}` |

### Worker heartbeat-watch event kinds

The heartbeat-watch plugin ([`apps/api/src/plugins/heartbeat-watch.ts`](../../../apps/api/src/plugins/heartbeat-watch.ts)) polls `worker:heartbeat:<name>` keys every 30 s for the six known workers (`rcon`, `log-ingest`, `audit-archiver`, `event-partition`, `diag-flush`, `metrics-sampler`). The tick uses an `inFlight` guard (mirroring `pgHealthTick`) so a slow Redis tick never overlaps a previous one. Both kinds carry `component='api'`, no `serverId`, no `actorSteamId64`. Listener-side `app.diag.emit(...)` rejections are caught and logged at `warn` (`heartbeat-watch tick failed`) so a Redis hiccup never propagates out of the interval.

| Kind | When | `severity` | Payload |
|---|---|---|---|
| `worker.heartbeat_lost` | A worker's heartbeat key has been absent for more than 30 s AND the plugin has not yet reported the outage. Emitted exactly once per outage — the worker name is held in an internal `reported: Set<string>` until the key reappears. | `error` | `{ worker: string }` |
| `worker.heartbeat_recovered` | A worker's heartbeat key reappears (via `pttl >= 0`) AFTER the plugin previously reported a `worker.heartbeat_lost` for it. Subsequent ticks while the key is healthy are silent until the next outage. | `info` | `{ worker: string }` |

### WebSocket lifecycle event kinds

Each WebSocket route ([`apps/api/src/routes/live.ts`](../../../apps/api/src/routes/live.ts), [`apps/api/src/routes/server-logs.ts`](../../../apps/api/src/routes/server-logs.ts), [`apps/api/src/routes/server-install.ts`](../../../apps/api/src/routes/server-install.ts)) emits diag events on connection lifecycle so the bundle's per-server brief can correlate disconnect storms with backend errors. All three kinds carry `component='api'`. The two per-server routes (`/api/v1/servers/:id/logs/ws`, `/api/v1/servers/:id/install/ws`) populate `serverId` from the URL params; `/api/v1/ws/live` is global so `serverId` stays unset. Each `app.diag.emit(...)` is wrapped with `.catch(() => undefined)` so a Redis hiccup never propagates back into the WebSocket handler. The `reason` buffer on `ws.disconnected` is sliced to 200 chars to keep `diag:queue` payloads small.

| Kind | When | `severity` | Payload |
|---|---|---|---|
| `ws.connected` | A client has completed the WebSocket upgrade handshake. Emitted before any application-level frame is sent. For the per-server routes, an invalid `:id` URL param produces NO emit at all — neither `ws.connected` nor `ws.disconnected` — so the connect/disconnect pairing invariant holds for every emitted lifecycle. | `info` | `{ url, [serverId] }` |
| `ws.disconnected` | The underlying socket fired `close`. Always paired with a prior `ws.connected` for the same connection. | `info` | `{ code, reason, url, [serverId] }` — `code` is the WebSocket close code (1000 normal, 1006 abnormal, 4000 panel pong-timeout, etc.); `reason` is `Buffer.toString().slice(0, 200)` (empty string when the client did not provide one). |
| `ws.error` | The underlying socket fired `error` (transport fault, malformed frame, etc.). Does NOT replace `ws.disconnected` — both fire when the error also drops the socket. | `warn` | `{ errorMessage, url, [serverId] }` |

### HTTP error layer event kinds

The `error-diag` plugin ([`apps/api/src/plugins/error-diag.ts`](../../../apps/api/src/plugins/error-diag.ts)) registers a Fastify `setErrorHandler` and a `process.on('unhandledRejection', ...)` listener so any thrown 5xx and any orphaned promise rejection becomes a diag event. Both kinds carry `component='api'`. The 5xx emit threads `requestId = req.id` and `actorSteamId64 = req.user?.steamId64?.toString()` when an authenticated identity is attached to the request; the unhandled-rejection emit cannot bind to a request and leaves both unset. Each `app.diag?.emit(...)` is wrapped with `.catch(() => undefined)` so a Redis hiccup never propagates back into the error path. Every error answers in the flat envelope described under Conventions ("Error envelope"): a 4xx as `{ error: '<code>', message? }`, a 5xx as `{ error: 'internal_error', request_id }`, never echoing `err.message`, which can carry SQL text and parameters (drizzle's `Failed query: … params: …`) or bridge internals; the detail lives only in the `http.5xx` diag event (#37). After reporting an unhandled rejection the plugin logs it at `fatal`, waits up to 2 s for the diag emit, and exits the process with code 1 so the container restart policy replaces an API in an unknown state; `{ exitOnUnhandledRejection: false }` (used by the integration harness) keeps the process alive. Every app instance attaches its own listener and removes it on `onClose`.

| Kind | When | `severity` | Payload |
|---|---|---|---|
| `http.5xx` | A route handler threw, OR `reply.send(err)` was called with `statusCode >= 500`. Status is computed as `reply.statusCode || err.statusCode || 500`. 4xx errors (400/401/403/404/422) are **not** emitted — only true server-side faults. | `error` | `{ method, url, status, err, stack }` — `method` is the HTTP verb, `url` is `req.url` including the query string, `status` is the resolved status code, `err` is `err.message`, `stack` is `err.stack?.slice(0, 2000)`. The 2000-char truncation prevents oversized `diag:queue` payloads from very deep stacks. |
| `http.unhandled_rejection` | Node's `process.on('unhandledRejection')` fires (a promise rejected without a `.catch()` and without an `await` upstream that would have surfaced it). Survives even if no Fastify request was in flight. | `fatal` | `{ reason }` — `String(reason).slice(0, 2000)`. The `message` field is `String(reason).slice(0, 200)` so the bundle's per-event header line stays compact. |

## Adding a route

1. Register in the relevant file under [`apps/api/src/routes/`](../../../apps/api/src/routes/).
2. Set `config.permissions: ['some:key']` (use [`packages/shared-config/src/permissions.ts`](../../../packages/shared-config/src/permissions.ts) or extend it).
3. If it mutates state (`POST`/`PUT`/`PATCH`/`DELETE`), set `config.audit: { action, resource }`. The CI gate fails the build otherwise.
4. Update this file's table.
