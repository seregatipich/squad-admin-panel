# `shared-config` — invariants pinned at build time

Constants and pure helpers that must match across components, importable as `@squad/shared-config`. It reads no environment variable itself; its one environment helper, `readSecretEnv`, reads the setting it is asked for from the environment it is handed. It depends on `@squad/shared-types` for `parseIpv6Groups` (used by `outbound-url.ts` and `banned-ips.ts`). Details: [api.md](api.md).

## Export paths

| Path | Browser-safe | Contents |
|---|:---:|---|
| `@squad/shared-config` | No (`node:stream`) | Full barrel for API, workers, server components |
| `@squad/shared-config/permissions` | Yes | `PERMISSIONS`, `PERMISSION_KEYS`, `PERMISSION_CATEGORIES`, `PermissionDef`, `PermissionKey`, `isPermissionKey` |
| `@squad/shared-config/role-colors` | Yes | `ROLE_COLORS`, `RoleColor`, `ROLE_COLOR_SET`, `isRoleColor` |
| `@squad/shared-config/log-stream` | Yes | `LOG_SOURCES`, `LOG_LEVELS`, `sourceCode`, `encodeLogEntry`/`decodeLogEntry`, `PANEL_LOGS_STREAM` |

Client components must use the sub-paths: the barrel re-exports `log-stream-sink.ts`, and Next.js fails with `Module not found: Can't resolve 'node:stream'` when a client bundle imports the barrel.

## Source files

[`packages/shared-config/src/`](../../../packages/shared-config/src/): `bridge-methods.ts`, `permissions.ts`, `role-colors.ts`, `encryption.ts`, `secret-env.ts`, `heartbeat.ts`, `graceful-shutdown.ts` (one shutdown controller: registers `SIGINT`/`SIGTERM` before the first async startup step, remembers an early signal, runs cleanup once), `log-stream.ts`, `log-stream-sink.ts`, `metrics-pack.ts`, `outbound-url.ts`, `rcon-host.ts`.

## Why these are shared

- The bridge-method allowlist must be identical in [`apps/bridge`](../bridge/README.md) (Go hardcodes it) and the TS clients. `test/bridge-go-parity.test.ts` checks methods, config files, roots, images, container pattern and `BRIDGE_MAX_FRAME_BYTES` against the Go source (`handlers.go`, `rpc/frame.go`); `apps/api/test/e2e/bridge-rpc.e2e.test.ts` cross-checks every method on the live socket. Drift shows up as `invalid_args`/`forbidden`, a rejected config write, or `container_run` failing on an image.
- Permission keys are written into route configs and the DB; drift silently breaks authorization.
- `ROLE_COLORS` must equal the `roles_color_palette` SQL CHECK; `role-colors.test.ts` reads that constraint from `0009_panel_rbac.sql` (if it fails with "CHECK constraint not found", the migration was renamed or the format changed: `grep -n roles_color_palette packages/db/drizzle/*.sql`).
- `HOT_RELOAD_FILES` decides whether a config save sends `AdminReloadServerConfig`; `ROTATION_FILES` (which includes the two ban files and `ServerMessages.cfg`) apply at the next match with no command.

## Adding a permission key

Append an entry to `PERMISSIONS` in `permissions.ts` (`PermissionKey` and `PERMISSION_KEYS` are derived), then reference it in route `config.permissions` in `apps/api`. Enforcement model: [`architecture/rbac.md`](../../architecture/rbac.md). Adding a bridge method: [`bridge/api.md`](../bridge/api.md#adding-a-new-method).

## Environment variables used by callers

Not read here, but they shape how callers use the values: `RCON_HOST_DEFAULT` (`resolveRconHost()` callers) and `BRIDGE_SOCKET` (`PANEL_BRIDGE_SOCKET` in `worker-scheduler` and `worker-config-sync`) overriding `BRIDGE_SOCKET_DEFAULT`. See [environment-variables.md](../../operations/environment-variables.md).

## Testing

`pnpm --filter @squad/shared-config exec vitest run`; no services needed. See [testing.md](../../development/testing.md).

## Troubleshooting

- `BridgeError('forbidden')` on a write under `PANEL_CONFIGS_ROOT`: the Go path allowlist in `apps/bridge/internal/handlers/handlers.go` drifted from `bridge-methods.ts`.
- Worker shown dead while its container runs: the heartbeat key has a 30 s TTL; a long event-loop stall or a wedged loop (see the progress gate in [api.md](api.md#heartbeatts)) lets it expire. Check `redis-cli TTL worker:heartbeat:<name>` and the worker logs.
- A source missing from `panel:logs`: the worker is down or its pino logger is not wired to `redisSinkStream`.
