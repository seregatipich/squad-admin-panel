# `shared-config` — API reference

Value lists (permission keys, colours, config file names) live in the source files under [`packages/shared-config/src/`](../../../packages/shared-config/src/); this page documents behaviour.

## `config-files.ts`

- `ALLOWED_CONFIG_FILES`: the editable `.cfg` names; the web config editor offers nothing else.
- `HOT_RELOAD_FILES` (`Admins.cfg`, `RemoteAdminListHosts.cfg`): Squad re-reads them after `AdminReloadServerConfig`.
- `ROTATION_FILES`: layer, rotation and voting files plus the two ban files and `ServerMessages.cfg`, which the game reads only at server start and at each match start.
- `GAME_WRITTEN_FILES`: files the game itself writes, so the editor treats them as drift-prone.
- `configFileClass(name)` returns `'hot_reload' | 'rotation' | 'requires_restart'`; the editor shows no banner, an informational hint, or a "restart required" warning respectively.

## `permissions.ts` and `role-colors.ts`

- `PERMISSIONS` entries are `{ key, category, label, dangerous?, unimplemented? }`. `dangerous` means the UI requires explicit confirmation and the role editor flags it; `unimplemented` means the key exists in the registry but has no active code path. `PERMISSION_KEYS`, `PERMISSION_CATEGORIES` and `PermissionKey` are derived; `isPermissionKey(x)` is the type guard.
- `ROLE_COLORS` is the 16-colour palette (Tailwind names); `isRoleColor(x)` is the guard.

## `admins-config.ts`

Builds and parses the block between `//SQUAD-PANEL BEGIN` and `//SQUAD-PANEL END` in `Admins.cfg` (`RoleEntry`, `AdminEntry`). Everything outside the markers is preserved byte for byte, and segments use CRLF as the game file does.

## `ban-length.ts`

`BAN_LENGTH_PATTERN` is the `AdminBan` duration grammar: a bare number of days, or a number with a unit suffix (`s`, `m`, `h`, `d`, `w`, `M`, `y`); a bare `0` means permanent. `isValidBanLength` validates input (it also refuses a zero amount with a unit); `parseBanLengthToExpiry` resolves a length to an expiry.

## `banned-names.ts`

`BANNED_NAME_MATCH_TYPES` (`exact`, `substring`, `regex`), `BANNED_NAME_ACTIONS` (`kick`, `alert`) and the length limits the rule form applies before it submits.

## `soldier-kit.ts`, `soldier-roles.ts`, `vehicle-blueprints.ts`, `vehicle-catalog.ts`

Generated or hand-kept game data: `SOLDIER_PAWN_ROLE_IDS` maps a soldier pawn class to the roster role ids that spawn as it, `rolesOfSoldierPawn(pawn)` looks a class up by its exact name and `resolveKit(pawn, rosterRole)` picks the kit shown on a combat row; the vehicle tables map an engine blueprint class to a catalog id. The generators and the rules are in [game-assets.md](../web/game-assets.md).
