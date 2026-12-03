# `shared-types` — types and schemas shared with the backend

The shapes the web app reads from garnison-backend, importable as `@squad/shared-types`. It has no environment variables or runtime configuration. It depends on `zod ^4`; consumers must use the same Zod major or `instanceof ZodError` checks fail. API reference: [api.md](api.md).

The backend owns these contracts; this package is the web side's copy. Changing a field here without the backend changing it, or the other way round, is a defect that `apps/web/src/lib/api-contract.test.ts` and `apps/web/test/live-bus-parity.test.ts` are there to catch.

## Export paths

`@squad/shared-types` (barrel), and the single-module paths `/events`, `/live-events`, `/players`, `/server-settings`, `/servers`, `/squad-crowns` and `/url`. All are browser-safe.

## Files

[`packages/shared-types/src/`](../../../packages/shared-types/src/): `events.ts` (`EventEnvelope`, `EVENT_TYPES`, payload schemas), `live-events.ts` (the `LiveEvent` union the WebSocket carries), `players.ts` (player list and profile rows), `servers.ts` (the server row fields pickers read), `server-settings.ts` (the server settings contract and its bounds), `squad-crowns.ts`, `url.ts` (an `href`-safe URL schema). `index.ts` re-exports everything; `test/index.test.ts` fails when a module is not re-exported.

## Event contract

`EventEnvelope` (validated by `eventEnvelope`, a `z.strictObject`): `event_id` (UUIDv7), `version`, `type` (`EventType`), `server_id` (UUID or null for host-scope events), `ts` (ISO-8601 UTC), `actor`, `correlation_id`, `payload`. `EVENT_TYPES` in `events.ts` is the authoritative tuple of types. The web app consumes events through the live bus ([web README](../web/README.md)); it produces none.

## Testing

`pnpm --filter @squad/shared-types exec vitest run`; no services needed. See [testing.md](../../development/testing.md).

## Troubleshooting

- A Zod issue on a field you believe is right: find the schema in `packages/shared-types/src/` and compare with the backend's response. IDs use `z.guid()`; request schemas are `z.strictObject`, so an extra key is rejected.
- `eventEnvelope.parse()` throws "Invalid option" on `type`: the backend emits a type missing from `EVENT_TYPES`. Add it; a consumer that must tolerate unknown types uses `safeParse` and skips.
- `validatePayload('player.connected', ...)` returns `ok: false`: usually `steam_id64` is a number instead of a string (`/^\d{17}$/`), `eos_id` is `''` instead of `null`, or `name` exceeds 128 characters.
