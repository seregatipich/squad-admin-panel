# `shared-config` — rules the web app shares with the backend

Constants and pure helpers, importable as `@squad/shared-config`. It reads no environment variable and does no I/O, so every export is browser-safe. It depends on `@squad/shared-types`. Details: [api.md](api.md).

These values mirror rules that garnison-backend enforces. The backend is the authority; this package lets the web app validate input and render the same labels without a round trip. When the backend changes a rule, change it here in the same pass.

## Export paths

| Path | Contents |
|---|---|
| `@squad/shared-config` | Barrel of everything below |
| `@squad/shared-config/permissions` | `PERMISSIONS`, `PERMISSION_KEYS`, `PERMISSION_CATEGORIES`, `PermissionDef`, `PermissionKey`, `isPermissionKey` |
| `@squad/shared-config/role-colors` | `ROLE_COLORS`, `RoleColor`, `ROLE_COLOR_SET`, `isRoleColor` |
| `@squad/shared-config/config-files` | `ALLOWED_CONFIG_FILES`, `HOT_RELOAD_FILES`, `ROTATION_FILES`, `GAME_WRITTEN_FILES`, `configFileClass` |
| `@squad/shared-config/admins-config` | Render and parse the panel-managed block of `Admins.cfg` |
| `@squad/shared-config/ban-length` | The `AdminBan` duration grammar |
| `@squad/shared-config/banned-names` | Banned-name rule vocabulary and limits |
| `@squad/shared-config/soldier-kit`, `soldier-roles` | Soldier pawn class to roster role ids, kit resolution |
| `@squad/shared-config/vehicle-blueprints`, `vehicle-catalog` | Vehicle blueprint class to catalog id |

## Why these are shared

- Permission keys appear in the role editor, the navigation gates and `me.permissions`; drift silently hides or exposes UI. The registry must contain every key the backend knows.
- `ROLE_COLORS` is the palette the backend accepts for a role; a colour outside it is rejected.
- `HOT_RELOAD_FILES` and `ROTATION_FILES` decide which banner the config editor shows after a save (none, "applies at the next match", "restart required").
- The vehicle and soldier tables are generated from a game build and checked in as data ([game-assets.md](../web/game-assets.md)).

## Adding a permission key

Append an entry to `PERMISSIONS` in `permissions.ts` (`PermissionKey` and `PERMISSION_KEYS` are derived) after the backend has added it, then gate the UI on it through `me.permissions`.

## Testing

`pnpm --filter @squad/shared-config exec vitest run`; no services needed. Mutation tests: `pnpm turbo run test:mutation --filter=@squad/shared-config`. See [testing.md](../../development/testing.md).
