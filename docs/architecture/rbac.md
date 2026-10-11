# RBAC

The panel uses a permission-key model. A role is a bag of permission-key strings. Adding a new permission is a one-line append in [`packages/shared-config/src/permissions.ts`](../../packages/shared-config/src/permissions.ts) — no migration, no client changes.

## Permission registry

Each entry in `PERMISSIONS` is a `PermissionDef` with:
- `key` — unique string identifier (e.g. `server:start`)
- `category` — one of the 17 values in `PERMISSION_CATEGORIES` (56 keys in total)
- `label` — human-readable Russian description
- `dangerous?: true` — present when the action is destructive or irreversible
- `unimplemented?: true` — present when the action is planned but not yet active

Current keys by category:

| Category | Keys |
|---|---|
| servers | `server:view`, `server:install`, `server:start`, `server:stop`, `server:force_stop`, `server:restart`, `server:delete`, `server:edit_settings`, `server:update`, `server:download_logs` |
| configs | `config:view`, `config:edit`, `config:rollback` |
| players | `player:view`, `player:view_ips`, `player:manage_alt_detection`, `player:view_notes`*, `player:edit_notes`*, `player:set_flags` |
| moderation | `mod:kick`, `mod:warn`, `mod:ban_temp`, `mod:ban_perm`, `mod:unban`, `ban_source:view`, `message_template:manage`, `banlist:read` |
| admin_groups | `admin_group:view`, `admin_group:edit` |
| whitelist | `whitelist:view`, `whitelist:edit` |
| host | `host:view`, `host:metrics`, `host:manage` |
| audit | `audit:view`, `audit:export`* |
| events | `events:view` |
| users | `user:view`, `user:manage_roles` |
| roles | `role:view`, `role:create`, `role:edit`, `role:delete` |
| backup | `backup:view`*, `backup:trigger`*, `backup:restore`* |
| api_tokens | `api_token:create`, `api_token:revoke`* |
| discord | `discord:link`*, `integration:manage` |
| triggers | `trigger:view`, `trigger:edit` |
| scheduler | `scheduler:view`*, `scheduler:edit`* |
| balancer | `balancer:view`, `balancer:edit` |
| issues | `issue:view` |

_* = `unimplemented: true` — key is registered but no route enforces it yet.
`admin_group:view` and `admin_group:edit` are production-active: they protect
`/api/v1/admins-cfg/drift` and `/api/v1/admins-cfg/sync`.
`whitelist:view` and `whitelist:edit` are production-active too — they protect the routes
`/api/v1/whitelist/*`. The whitelist role is an ordinary **global** role
(`panel_meta.whitelist_role_id`) that is replicated into each server's `Admins.cfg`
via `publishAdminsCfgSyncForAllServers` (see decision WL-2 in
[`decisions.md`](./decisions.md)).
`api_token:create` is derived (it needs `can_manage_infrastructure`) and shown as a token
scope, but `POST /api/v1/me/tokens` does not require it: the 2026-04-25 API-token decision in
[`decisions.md`](./decisions.md) lets every signed-in user mint tokens within their own
permissions, so enforcing the key would stop every role without `can_manage_infrastructure`
from minting tokens it mints today. Whether to enforce it is an open product decision (#157)._

Routes refer to these as literal strings; the type system narrows them to `PermissionKey`.

## Role colors

Roles have a `color` column constrained by `CONSTRAINT roles_color_format CHECK (...)` (migration `0014`): either one of the 16 palette names or a `#RRGGBB` hex code. The 16 names are mirrored in [`packages/shared-config/src/role-colors.ts`](../../packages/shared-config/src/role-colors.ts) as `ROLE_COLORS`, and `isRoleColor` accepts them and hex codes. `packages/shared-config/test/role-colors.test.ts` checks the names against the original `roles_color_palette` constraint in migration `0009`, and `role-colors-hex.test.ts` covers the hex form.

## Enforcement

Every authed route lists its permissions in `config.permissions`:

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

The shared `onRequest` hook (`apps/api/src/plugins/auth.ts`) returns 401 for anonymous calls and 403 for missing permissions.

### Fail-closed default (#246)

The hook is **fail-closed**: a route requires an authenticated session (`req.user`) unless it explicitly opts out with `config.public: true`. `config.permissions` narrows further, requiring specific permission keys on top of a session. There is no third, implicit state — a route that sets neither field is authenticated-required by default, not public.

```ts
// apps/api/src/plugins/auth.ts
if (req.routeOptions?.config?.public === true) return;
if (!req.user) {
  reply.code(401).send({ error: 'unauthenticated' });
  return;
}
const required = req.routeOptions?.config?.permissions ?? [];
// ...403 loop against `required`
```

Before #246 the check was inverted: a route with no `config.permissions` returned early and was silently public. Because most routes in this codebase authorise through an in-handler `Guard()` helper rather than `config.permissions`, that gap was usually masked — but two routes shipped to production unauthenticated purely because nobody had added `config.permissions`: `GET /api/docs*` (the full OpenAPI schema and Swagger UI) and `GET /api/v1/host/bridge-status`. `config.public: true` makes "this route is intentionally public" an explicit, reviewed decision instead of an accident of omission. It is reserved for a short, deliberate allowlist: health/readiness probes (`/health`, `/ready`), signature- or token-gated webhooks (`integrations-balancer.ts`, `integrations-vip.ts`, `discord-interactions.ts`, `public-media.ts`'s upload-token redemption), the public data portals (`public-stats.ts`, `public-clans.ts`, `public-appeals.ts`), the pre-login BSS SSO round-trip (`auth-bss.ts`), and the setup wizard's status probe (`setup.ts`'s `GET /status`, not `POST /complete`). The API's Prometheus registry, `GET /metrics`, is not on this list: it requires `host:metrics` and Caddy does not route it (#9).

### Player IP visibility (#10)

Raw player IPs, and the per-IP coordinates derived from them, are gated by `player:view_ips` (granted only to roles with `can_view_ips`), never by `panel_access` alone. Routes that return other data alongside IPs read the effective permission set (`req.user.permissions.permissions`), so an API token sees IPs only when its scopes include `player:view_ips`:

- `GET /api/v1/players/:playerId` — `ips: []` and `ips_visible: false` without it.
- `GET /api/v1/events/:eventId` and `GET /api/v1/events/export` — the top-level `ip` of every event payload (e.g. `player.connected`) is returned as `null` without it. All `/api/v1/events*` routes additionally require `events:view` through `config.permissions`, so a token must carry that scope to read the journal.
- `GET /api/v1/players/:playerId/geo-anomalies` and `GET /api/v1/geo-anomalies` — `points` (IP + latitude/longitude) is empty without it; the country-level summary stays.

### Player ids in the event journal and chat (#157)

Steam and EOS ids are `player:view` data («Список игроков, ник, SteamID»), so `events:view` alone does not reveal them. A session role with `panel_access` always holds `player:view`; the rule bites for an API token scoped to `events:view` (or `server:view`) without it. `redactEventPayload` in `apps/api/src/lib/ip-visibility.ts` applies it, together with the IP rule above:

- `GET /api/v1/events/:eventId`, `GET /api/v1/events/export` and `GET /api/v1/servers/:id/events` — every `steam_id64`/`eos_id` key in the payload, at any depth (`squad.*` player refs, `moderation.*`, `externalban.matched`), is `null`; the `rcon.players_polled` roster is an empty list; SteamID64/EOS ids inside free text (the `rcon.admin_command` summary) read `[redacted]`.
- `GET /api/v1/events`, the envelope's `actor` and the CSV `actor_id` column — a `player` actor's id (the EOS id of squad history) is `null`.
- `GET /api/v1/chat/messages` and `/count` — the `direct` scope (private player-to-player messages) needs `player:view`: asking for it without the key answers `403 { error: 'forbidden', required: 'player:view' }`, and an unscoped query leaves `direct` rows out.

- `GET /api/v1/chat/messages` rows carry only the panel player uuid and nickname (`player: { id, nickname }`), never a Steam or EOS id, for every caller. The live `chat.message` frame does carry `steam_id64`/`eos_id`, so `redactLiveEventForViewer` (`apps/api/src/lib/live-event-access.ts`, built on `redactPlayerIdFields`) nulls both for a socket without `player:view`, on live frames and on the replayed chat tail alike; a socket with `player:view` receives them as before. The check reads the socket's permissions, which are refreshed on every revalidation. There is no chat export route.

The live `server.events.appended` frame carries only a server id and event kinds, so it needs no redaction.

### Panel reads narrowed to a catalogue scope (audit #89/#101/#114)

A route guard that checks only `panel_access` lets an API token through as soon as it carries any one scope (`narrowToTokenScopes` keeps `panelAccess` for every non-empty scope set). The reads below therefore also declare a catalogue key in `config.permissions`, and keep their `panel_access` guard so a session role without `panel_access` stays out even when it holds an explicit `role_permissions` row:

| Route | Scope |
|---|---|
| `GET /api/v1/chat/messages`, `GET /api/v1/chat/messages/count` | `events:view` |
| `GET /api/v1/automation-rules`, `GET /api/v1/automation-runs` | `trigger:view` |
| `GET /api/v1/ban-sources`, `GET /api/v1/ban-sources/options`, `GET /api/v1/ban-sources/:id` | `ban_source:view` |
| `GET /api/v1/analytics/dashboard` | `server:view` |

Issue #99 closed the rest of this gap. Every other read that authorised on `panel_access` alone now declares the key it belongs to, and keeps its `panel_access` guard:

| Scope | Routes |
|---|---|
| `player:view` | banned names (`GET /banned-names`, `/banned-names/check`), clans (every `GET /clans*` read), economy reads (`/players/:id/bonus-balance`, `/bonus-transactions`, `/bonus-transactions/count`, `/bonus-shop/tiers`, `/settings/economy`), leaderboards (`/leaderboards`, `/leaderboards/bonuses`), media reads (`/media/:id`, `/media/:id/stream`, `/media/:id/publications`, `/players/:id/media`, `/moderation-actions/:id/media`, `/integrations/media-publishing`), `/message-templates`, `/players/:id/moderation-actions`, the notes feed (`/notes`, `/notes/authors`, `/notes/export`), `/geo-anomalies` and `/players/:id/geo-anomalies`, `/players/:id/match-summary`, `/seed-contribution`, `/steam-friend-check`, `/vote-stats`, `/subscriptions`, `/players/search`, reports (`GET /reports`, `/reports/:id`, `/reports/:id/actions`), `/settings/coplay`, `/suspects` |
| `events:view` | `/matches` (list, `count`, `export`, `:id`), `/seasons`, `/statistics`, `/analytics/votes` |
| `server:view` | `/layers`, `GET /servers/:id/map`, `/map-vote*` reads, `/rotation`, `/rotation-schedule`, `/seeding`, `/seed-schedule` (and `/history`), `/scheduled-tasks` (and `/history`), `/seed-call`, `/seed-subscriptions` |
| `ban_source:view` | `GET /external-bans`, `GET /players/:id/external-bans` (external bans come from ban sources) |
| `trigger:view` | `GET /alert-rules`, `GET /alerts` |
| `issue:view` | every route of the issue tracker (`/issues*`, `/players/:id/issues`) |

Writes whose only guard was `panel_access`, or a clan membership the token owner holds, take the module's key too: clan writes, `POST /reports`, `POST /media/link`, `POST /media/upload-tokens` need `player:view`; issue writes need `issue:view`. `POST /moderation-actions/:id/revert` declares `mod:unban` on top of its live-Squad `ban` guard (#157); `mod:unban` is itself derived only for roles with Squad `ban`, so no session role gains or loses access. Reads and writes gated on a role flag (`can_manage_*`, `can_handle_reports`, `combat_view`, `can_edit_roles`) or a live-Squad permission need no key: `narrowToTokenScopes` never delegates those to a token. Own-account routes (`/me/*`, `/auth/*`) are exempt. `apps/api/test/security/api-token-scope.test.ts` probes every module with an unrelated scope (403) and with the right one.

Session users with `panel_access` are unaffected: `derivePanelPermissions` grants them every catalogue key.

### Alt-detection settings (#43)

`GET /api/v1/settings/alt-detection` needs `player:view_ips` and reports `can_edit`. `PUT /api/v1/settings/alt-detection` and `POST`/`DELETE …/ignored-ips` need `player:manage_alt_detection`, which a role gets only with both `can_view_ips` and `can_edit_roles` (Owner always): weights, thresholds and ignored ranges can switch shared-IP matching off panel-wide, so IP-history read access alone must not change them. Ignore entries broader than `/8` (IPv4) or `/32` (IPv6) are rejected with 400.

### Config secrets (#10)

`config:view` and `server:view` never grant a config secret. The `Password=` value of `Rcon.cfg` and the `LicenseKey=` value of `License.cfg` exist in plaintext only in the file on disk (and encrypted in `server_credentials`); every config response (`GET /configs/:name`, `versions/:vid`, `diff`, `blame`, `drift/diff`, `GET /servers/archive/:id/configs/:filename`) and every `config_versions` row the panel writes (editor writes, install seed, reset-default, deletion backup) carries `********` instead. Reads also mask rows written before the fix, since `config_versions` is append-only. See `apps/api/src/lib/config-secrets.ts`.

`Password=` and `Port=` in `Rcon.cfg` are panel-managed (#42): a write through the config editor (PUT, restore, drift accept/revert, reset-default) whose resulting file disagrees with `server_credentials` is refused with `422 rcon_credentials_managed`, because the panel's RCON clients connect with the credentials row. A masked `Password=********` line is always filled with the `server_credentials` password (the file on disk only when no credentials row exists). Other lines stay editable.

### Per-file config write permissions (#42)

`config:edit` (and `config:rollback` for restore/revert) is not enough to write a config file whose content grants what another permission guards. The write routes (`PUT /configs/:name`, `restore/:vid`, `drift/accept`, `drift/revert`, `reset-default`) also require:

| File | Extra permission | Why |
| --- | --- | --- |
| `Bans.cfg`, `RemoteBanListHosts.cfg` | `mod:ban_perm` (derived only for roles with the squad `ban` permission) | a line bans a player |
| `Admins.cfg`, `RemoteAdminListHosts.cfg` | `user:manage_roles` (derived only for roles with `can_assign_roles`) | a line grants Squad admin rights |

A caller without it gets `403 { error: 'forbidden', required_permission }` and the file is not touched.

## Audit-coverage CI gate

`apps/api/test/audit-coverage.test.ts` builds the route table with `registerRoutes()` — the same list `server.ts` serves — and fails the suite if any `POST`/`PUT`/`PATCH`/`DELETE` lacks a declarative `config.audit: { action, resource }`. The hook in `plugins/audit.ts` then writes one entry per request for every outcome, denied (`403`) and rejected (`404`/`409`/`422`) attempts included; a handler passes before/after snapshots through `req.auditSnapshots` (optionally `targetId`, extra `context` fields, and, for a dispatcher route or a signed webhook acting for a linked player, an `action` or `actor` override). A failed request with no user (an auth-hook 401/403, a public route's 4xx/5xx) is not recorded, so anonymous traffic cannot bloat the hash chain (#37). A handler whose change must commit atomically with its audit row calls `auditRequestInTransaction(tx, req, reply)` (`lib/request-audit.ts`) as the last statement of its transaction: the row is written there, the hook skips the request, and a failed audit insert rolls the change back. `'manual'` marks a handler that calls `writeAuditEntry` itself (the test checks its module does). `audit: false` is accepted only for machine-integration endpoints. Issue #99 moved the last 86 self-auditing routes (the frozen `LEGACY_SELF_AUDITED` list) onto the declarative form. Two flows keep per-target detail rows beside the request's own row, because each target is persisted as soon as its RCON command is confirmed: `POST /moderation-actions/bulk` and `POST /reports/:id/actions` (alts and failed targets), and `POST /reports/bulk-resolve` keeps one `report.update` row per resolved report. Until audit #102/#116 the guard registered a hand-picked set of route modules, so `ban-sources.ts` and `banned-names.ts` shipped with `audit: false` unnoticed.
