# `rbac` — public API

All routes need a session cookie (or a Bearer token with the matching scope): anonymous gets `401`, a missing permission `403`. Full signatures: [route reference](../api/route-reference.md). The role item and `createRole` body shapes are in [api data model](../api/data-model.md#role-item).

| Route | Permission | Notes |
|---|---|---|
| `GET /api/v1/roles` | `role:view` | Sorted `is_system_role DESC, name ASC`; each role has the flags, `squad_permissions`, `assigned_users_count` and an `etag`. |
| `GET /api/v1/roles/:id` | `role:view` | Role `etag` also sent as the `ETag` header. 404 `role_not_found`. |
| `POST /api/v1/roles` | `role:create` | Body: `name`, `color`, `description`, `squad_permissions`, role flags ([`createRole` body](../api/data-model.md#createrole-body)). 201 returns the role; 400 on validation (unknown color or permission key); 409 `role_name_taken`. Audit `role.create`. |
| `PUT /api/v1/roles/:id` | `role:edit` | Same fields, all optional (omitted means unchanged; `squad_permissions` replaces the list). Optional `expected_etag`: when the role changed since, nothing is written and the answer is `409 role_changed` with the current `role` (`null` if deleted); compared under a row lock. Without it the update is last-writer-wins. 400 `owner_role_immutable`, 404, 409 `role_name_taken`. Audit `role.update`. |
| `DELETE /api/v1/roles/:id` | `role:delete` | `players.role_id` of carriers becomes `NULL`. 400 `owner_role_immutable`, 404. Audit `role.delete`. |
| `GET /api/v1/users` | `user:view` | Players with a non-NULL `role_id`, joined to the role (`id, name, color, is_system_role`), sorted `last_seen_at DESC`. `assigned_at` / `assigned_by` are always `null`. |
| `GET /api/v1/players/:steamId/role` | `user:view` | `{role: {...}}` or `{role: null}`. |
| `PUT /api/v1/players/:steamId/role` | `user:manage_roles` | Body `{role_id: uuid \| null}` (`null` removes the role). 404 `role_not_found`; 409 `cannot_remove_last_owner`. Audit `player.role.assign`. |

Cache side effects: role `PUT`/`DELETE` call `invalidatePermissionCacheForRole` (immediately clears the entry of every carrier in this process); the role assignment calls `invalidatePermissionCache(steamId64)`. The 30 s TTL is the only thing that refreshes other processes.

Removed endpoints that return 404: the old many-to-many `.../players/:steamId/roles` routes, `GET /api/v1/setup/check-env`, `POST /api/v1/setup/init`.
