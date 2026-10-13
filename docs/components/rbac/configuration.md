# `rbac` — configuration

No RBAC-specific environment variables; the permission cache is process-local and needs no Redis.

| Name | Required | Default | Environment | Description | Sensitive |
|---|---:|---|---|---|---|
| `DATABASE_URL` | yes | — | api | Postgres for `roles`, `role_permissions`, `players`, `panel_meta`. | yes |

Constants in [`apps/api/src/lib/rbac.ts`](../../../apps/api/src/lib/rbac.ts): `TTL_MS = 30000`, `PERMISSION_CACHE_MAX_ENTRIES = 5000`.

The permission registry and the 16 role colors are code (`packages/shared-config/src/permissions.ts`, `role-colors.ts`); the SQL CHECK `roles_color_format` accepts those names or a `#RRGGBB` hex.
