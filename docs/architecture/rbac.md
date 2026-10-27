# RBAC

A role is a set of access flags plus permission keys. The key registry is `PERMISSIONS` in [`packages/shared-config/src/permissions.ts`](../../packages/shared-config/src/permissions.ts): each entry has `key`, `category`, a Russian `label`, and optional `dangerous` / `unimplemented` markers. Adding a key is a one-line append, no migration. Keys flagged `unimplemented` are registered but no route enforces them; the file is the only list of keys. Component detail: [components/rbac](../components/rbac/README.md); the design choice is in [decisions.md](decisions.md).

Notes on specific keys:

- `admin_group:*` guards `/api/v1/admins-cfg/drift` and `/sync`; `whitelist:*` guards `/api/v1/whitelist/*`. The whitelist role is an ordinary global role (`panel_meta.whitelist_role_id`) replicated into every server's `Admins.cfg`.
- `api_token:create` gates `POST /api/v1/me/tokens`: a role holds it through `can_manage_infrastructure` (or the Owner role), and a token's scopes are still limited to the minting user's own permissions.

Roles have a `color`: a palette name from `ROLE_COLORS` (`packages/shared-config/src/role-colors.ts`) or a `#RRGGBB` hex, enforced by the `roles_color_format` CHECK.

## Enforcement

Routes declare permissions as data and the global `onRequest` hook (`apps/api/src/plugins/auth.ts`) enforces them:

```ts
app.route({
  method: 'POST',
  url: '/api/v1/servers/:id/start',
  config: {
    permissions: ['server:start'],
    audit: { action: 'server.start', resource: 'server' },
  },
  handler: async (req, reply) => { /* ... */ },
});
```

The hook is fail-closed: a route needs an authenticated session (401 otherwise) unless it sets `config.public: true`; `config.permissions` then requires specific keys (403). `public: true` is a short reviewed allowlist: health/readiness probes, signature- or token-gated webhooks, public data portals (stats, clans), the pre-login SSO round-trip, and the setup status probe. `GET /metrics` is not public: it needs `host:metrics` and Caddy does not route it. Routes that authorise through an in-handler `Guard()` still require a session.

### Narrowing to a catalogue scope

`narrowToTokenScopes` keeps `panelAccess` for any non-empty scope set, so a bare `panel_access` guard would admit an API token with any single scope. Panel reads therefore also declare the catalogue key of their module in `config.permissions` (for example `player:view` for players, clans, media and reports; `events:view` for events, chat, matches and statistics; `server:view` for layers, rotation and schedules; `ban_source:view`; `trigger:view`) and keep their `panel_access` guard so a session role without it stays out. Reads and writes gated on a role flag or a live-Squad permission need no key: `narrowToTokenScopes` delegates such a flag only when the token holds every catalogue key the flag gates (`combatView` through `combat:view`, `canViewIps` through `player:view_ips`, ...), and never delegates flags without a key. Own-account routes (`/me/*`, `/auth/*`) are exempt. `apps/api/test/security/api-token-scope.test.ts` probes every module with an unrelated scope (403) and the right one.

### Data visibility rules

- **Player IPs** need `player:view_ips` (roles with `can_view_ips`): without it `GET /players/:id` returns `ips: []`, event payload `ip` fields are `null`, and geo-anomaly `points` are empty. An API token sees IPs only when its scopes include the key.
- **Combat data** (combat events, teamkills, the vehicle catalogue, the `matches/:id` timeline, another player's dossier) needs the role's `combat_view` flag. An API token carries it only when its scopes include `combat:view`, which a role holds while it has `combat_view` (#256).
- **Player ids** (`steam_id64`, `eos_id`) are `player:view` data. `redactEventPayload` (`apps/api/src/lib/ip-visibility.ts`) nulls them in event payloads and actors, empties the `rcon.players_polled` roster and masks ids in free text. The `direct` chat scope needs `player:view` (403 otherwise), and without it `playerQuery` of `GET /chat/messages[/count]` matches nicknames only: an id typed there is plain text, so it cannot confirm that an account exists. `GET /chat/messages` rows never carry Steam or EOS ids; the live `chat.message` frame is redacted per socket by `redactLiveEventForViewer` (`apps/api/src/lib/live-event-access.ts`).
- **Alt detection**: reading settings needs `player:view_ips`; changing them needs `player:manage_alt_detection` (roles with both `can_view_ips` and `can_edit_roles`). Ignore ranges broader than `/8` (IPv4) or `/32` (IPv6) are rejected.
- **Config secrets**: `Password=` in `Rcon.cfg` and `LicenseKey=` in `License.cfg` appear as `********` in every config response and every `config_versions` row (`apps/api/src/lib/config-secrets.ts`); older rows are masked on read. `Password=` and `Port=` in `Rcon.cfg` are panel-managed: a write that disagrees with `server_credentials` is refused with `422 rcon_credentials_managed`.
- **Per-file write permissions**: config write routes (`PUT`, `restore`, `drift/accept`, `drift/revert`, `reset-default`) need `config:edit` (or `config:rollback`) plus `mod:ban_perm` for `Bans.cfg` / `RemoteBanListHosts.cfg` or `user:manage_roles` for `Admins.cfg` / `RemoteAdminListHosts.cfg`; otherwise `403 { error: 'forbidden', required_permission }`.
- **`Bans.cfg` is written by the game** (every `AdminBan` appends a line), so holding `mod:ban_perm` plus `config:rollback` / `config:edit` does not allow a whole-file overwrite from stored content: `restore`, `drift/revert` and `reset-default` of `Bans.cfg` answer `409 { error: 'game_written_file' }` before any read or write, for every role including the owner. `drift/accept` and the editor `PUT` stay available; a `PUT` of an existing `Bans.cfg` without `base_sha256` is refused with `409 stale_base`, and a ban is lifted line by line through `POST /moderation-actions/:id/revert`. For every file, a write that would replace on-disk bytes no `config_versions` row holds first appends them as a `system` version, so no permitted write destroys unrecorded content (`snapshotUnrecordedDisk` in `apps/api/src/lib/server-configs/write.ts`). `POST /servers/:id/restore-configs` (`config:edit`) is the one whole-file `Bans.cfg` write that stays allowed, because loading an archived ban list into a new server is its purpose; it runs the same snapshot first and does not ask for `mod:ban_perm`. The depot re-seed of `POST /servers/:id/install` on a `failed` server (`server:install`) runs it too, for every config file.
- `POST /moderation-actions/:id/revert` declares `mod:unban` on top of its live-Squad `ban` guard.

## Audit-coverage CI gate

`apps/api/test/audit-coverage.test.ts` builds the route table with `registerRoutes()` and fails if any `POST`/`PUT`/`PATCH`/`DELETE` lacks `config.audit: { action, resource }`. The hook in `plugins/audit.ts` writes one entry per request for every outcome, including denied (403) and rejected (404/409/422) attempts; a failed request with no user (auth-hook 401/403, a public route's 4xx/5xx) is not recorded. Handlers pass snapshots through `req.auditSnapshots` (optionally `targetId`, extra `context`, and an `action` or `actor` override for dispatcher routes and signed webhooks). A handler whose change must commit atomically with its audit row calls `auditRequestInTransaction(tx, req, reply)` (`lib/request-audit.ts`) as the last statement of its transaction; the hook then skips the request. `'manual'` marks a handler that calls `writeAuditEntry` itself, and `audit: false` is accepted only for machine-integration endpoints. `POST /moderation-actions/bulk` and `POST /reports/:id/actions` keep per-target detail rows beside the request row, and `POST /reports/bulk-resolve` keeps one `report.update` row per report.
