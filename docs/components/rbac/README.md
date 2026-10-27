# `rbac` — role-based access control for the panel

Controls which Steam users can log into the panel and what they can do. A player has access by holding a non-NULL `role_id`; the role carries access flags and permission keys that gate every API route and UI element. The model, enforcement hook, narrowing to token scopes, data-visibility rules and audit gate are in [architecture/rbac.md](../../architecture/rbac.md); the design choice is in [decisions.md](../../architecture/decisions.md).

## Responsibilities

- Permission registry (keys, categories, labels, `dangerous` / `unimplemented` flags): code, not data.
- Seeded roles; single role per player (`players.role_id`).
- Load and cache a player's effective permissions per authed request (process-local `Map`, TTL 30 s, max 5,000 entries, point-invalidated on role changes; no Redis).
- Owner role protection (immutable, last Owner cannot be removed) and the first-login Owner claim.
- Role CRUD and `/users` list ([api](api.md)).

Out of scope: Squad in-game admin groups (`Admins.cfg`; only the `admin_group:*` keys live here), per-server permission scoping (all permissions are global), multi-tenancy, role hierarchy, expiring assignments.

## Code locations

| Concern | File |
|---|---|
| Permission registry, role colors | [`packages/shared-config/src/permissions.ts`](../../../packages/shared-config/src/permissions.ts), [`role-colors.ts`](../../../packages/shared-config/src/role-colors.ts) |
| Permission loading + cache | [`apps/api/src/lib/rbac.ts`](../../../apps/api/src/lib/rbac.ts) |
| First-login Owner claim | [`apps/api/src/lib/first-owner.ts`](../../../apps/api/src/lib/first-owner.ts) |
| Routes | [`routes/roles.ts`](../../../apps/api/src/routes/roles.ts), [`routes/users.ts`](../../../apps/api/src/routes/users.ts), [`routes/players.ts`](../../../apps/api/src/routes/players.ts) |
| Schema | [`roles.ts`](../../../packages/db/src/schema/roles.ts), [`role-permissions.ts`](../../../packages/db/src/schema/role-permissions.ts), [`players.ts`](../../../packages/db/src/schema/players.ts), [`panel-meta.ts`](../../../packages/db/src/schema/panel-meta.ts) |
| Web | `apps/web/src/app/(dashboard)/roles/`, `.../users/page.tsx`, `apps/web/src/components/RoleColorDot.tsx` |

`apps/api/src/plugins/auth.ts` calls `loadAuthContext` (player identity plus the `loadUserPermissions` context, one cache entry) on every authed request; a warm entry costs no query. API tokens intersect their scopes with these permissions ([api-tokens](../api-tokens/README.md)).

## Data model

- `roles`: `name` unique; `color` CHECK `roles_color_format` (one of the 16 `ROLE_COLORS` slugs or `#RRGGBB`; `packages/shared-config/test/role-colors.test.ts` keeps the TS list and the migration in sync); `is_system_role` true only for Owner (API blocks PUT/DELETE on it).
- `role_permissions (role_id FK CASCADE, permission_key)`, unique pair. `permission_key` has no DB CHECK; the API validates with `isPermissionKey()` on every write. Adding a key is a one-line append to the registry, no migration.
- `players.role_id` nullable FK `roles` ON DELETE SET NULL (partial index `players_role_id_idx`). `NULL` means no panel access, and it is the sole access gate (no parallel state in session claims or Redis). Deleting a role strips its carriers; their cache entries are invalidated before the DELETE.
- `panel_meta`: singleton (`id = 1` CHECK). `first_owner_claimed` is set in the same transaction that assigns Owner and disables the claim permanently; `roles_seeded` is written only by the seeding migration.
- Seeded roles (a fresh install has six): Owner (system; every key including `unimplemented` ones), Admin and Moderator (`panel_access` only), QueuePriority (Squad `reserve` only), Cameraman, and Intern, a read-only trainee since migration 0160 (#205): `panel_access`, `combat_view`, explicit permissions mode with `server:view`, `player:view` and `events:view`, and Squad permissions without `kick`/`ban`. It reads the player card (kills, teamkills, chat, warns, kicks, bans) and is refused every mutating panel route; `apps/api/test/intern-player-card.test.ts` pins both. It cannot message players in game: the broadcast, squad-message and player-message routes need the panel key `server:message` as well as Squad `chat` (#210), and the trainee does not hold the key. The re-seed only touches an Intern still in its 0015 state. The other seeded roles have no `role_permissions` rows: panel permissions derive from the role's access flags at runtime, plus `role_squad_permissions` for in-game permissions. They are ordinary roles and can be deleted; nothing re-seeds them.

Cache constants (`apps/api/src/lib/rbac.ts`): `TTL_MS = 30000` (safety net), `PERMISSION_CACHE_MAX_ENTRIES = 5000` (oldest evicted). `config.permissions` is typed `readonly PermissionKey[]`, so a misspelt key fails typecheck; `audit-coverage.test.ts` and `apps/api/test/security/permission-matrix.*` guard the rest.

### Derived and explicit permissions

A role with `panel_access` gets its panel keys one of two ways, chosen by `roles.explicit_permissions`:

- **Derived (default).** Every catalogue key that passes the flag gates (`FLAG_GATES` in `apps/api/src/lib/rbac.ts`: role management, IP history, `combat:view` by `combat_view`, integrations, infrastructure, `mod:*` by Squad `kick`/`ban`, `server:message`, `server:change_map`, `server:seeding_settings`, `server:rcon_pause` and `server:squad_actions` by Squad `chat`, `changemap`, `manageserver` and `forceteamchange`; their routes need both the Squad permission and the panel key, #210/#213). A new ungated key reaches every such role automatically. `role_permissions` rows add nothing beyond `trigger:edit` and `message_template:manage`.
- **Explicit.** Exactly the role's `role_permissions` rows that pass the same gates. A row for a key whose flag or Squad permission the role lacks is inert; `PERMISSION_REQUIREMENTS` (`packages/shared-config/src/permissions.ts`) lists them for the role editor and `rbac-permission-requirements.test.ts` keeps the table equal to the gates. Role flags (`combat_view`, `can_manage_*`) and Squad permissions are not narrowed, so a session of such a role still reads combat data on `combat_view`; its API tokens can be delegated that flag only when the set holds `combat:view`. An API token of such a role is `role ∩ scopes`, so it cannot exceed the set. Owner ignores the mode.

An explicit role with no rows opens `/me` but no guarded route. The mode is a column, not "has rows": roles that already hold a `trigger:edit` row stay derived. Turning it off keeps the rows (inert in derived mode). The role editor (`/settings/groups`) shows the switch and a checklist grouped by category; keys the role cannot unlock are greyed out with what they need.

## Flows

**First-login Owner claim.** In `GET /api/v1/auth/steam/callback`, after the `players` upsert, `claimFirstOwner(db, steam_id64)` runs in one transaction under `pg_advisory_xact_lock(hashtextextended('panel_meta_first_owner', 0))`: if `first_owner_claimed` is false and no player holds the Owner role, it assigns Owner to this player and sets the flag; otherwise it is a no-op (a race loser sees the flag or an existing Owner). With no seeded Owner role it returns `no_owner_role` and the callback answers `500 owner_role_missing`. After a claim the bridge writes `/var/lib/squad-panel/.first-owner-claimed` (`{steam_id64, claimed_at}`); it is informational only and never read back, since the DB is authoritative.

**Login.** A role with `panel_access` gets a `panel`-scoped `__Host-sid` cookie and redirects to `/`; anyone else gets a `self_service`-scoped cookie and redirects to `/me` (own role and its expiry). `auth.ts` downgrades a `self_service` request to anonymous (401) on every route without `config.selfService`; the downgrade stops as soon as the player holds `panel_access`, no re-login needed.

**Permission load.** `loadUserPermissions(playerId)`: cache hit returns the context; a miss loads role and flags in one query (no role caches an empty context), derives the effective keys from flags plus `role_permissions`, and caches for 30 s.

**Invalidation.** `PUT /players/:steamId/role` calls `invalidatePermissionCache(playerId)`; `PUT`/`DELETE /roles/:id` call `invalidatePermissionCacheForRole(db, roleId)` (all carriers; for DELETE before the row is removed). The cache is per API process, so changes from another process (the `role-expirer` worker) or a direct DB edit show up only after the TTL or an api restart.

**Guards.** `PUT`/`DELETE` on the role with `is_system_role AND name = 'Owner'` returns `400 owner_role_immutable`; a role change that would leave zero Owners returns `409 cannot_remove_last_owner`.

## Troubleshooting

See [troubleshooting](troubleshooting.md) (no Owner, first-login wedge, stale permissions, missing Owner role).

## Testing

Unit: `packages/shared-config/test/permissions.test.ts` (unique keys, valid categories, `dangerous`/`unimplemented` are `true | undefined`) and `role-colors.test.ts`. Integration (`buildIntegrationApp`, real Postgres): `apps/api/test/roles-crud.test.ts`, `player-role-assign.test.ts`, `users-list.test.ts`, `first-owner.test.ts` (including the advisory-lock race), plus `audit-coverage.test.ts`. E2E against a live panel: `test/e2e/panel-rbac.e2e.test.ts` (needs `PANEL_TEST_URL`, `PANEL_TEST_COOKIE`). Not covered: multi-instance cache invalidation (cache is per process) and role-editor UI. See [testing](../../development/testing.md).

## Related

[architecture/rbac.md](../../architecture/rbac.md), [api-tokens](../api-tokens/README.md), [api reference](../api/README.md).
