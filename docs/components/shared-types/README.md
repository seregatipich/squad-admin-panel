# `shared-types` — Zod schemas and types

Single source of truth for cross-component contracts, importable as `@squad/shared-types`. It has no environment variables or runtime configuration; schemas behave identically in every environment. It depends on `zod ^4`; consumers must use the same Zod major or `instanceof ZodError` checks fail. API reference: [api.md](api.md).

## Export paths

`@squad/shared-types` (full barrel), `@squad/shared-types/events` (envelope, `EVENT_TYPES`, payload schemas, stream constants) and `@squad/shared-types/api` (`serverCreateInput` and other API DTOs). All are browser-safe.

## Files

[`packages/shared-types/src/`](../../../packages/shared-types/src/): `events.ts` (`EventEnvelope`, `EVENT_TYPES`, payload schemas), `live-events.ts` (the `LiveEvent` union the WebSocket carries, imported by the API and the web client), `squad-crowns.ts` (`rcon:squad-crowns:{serverId}` key helper, TTL, `squadCrownSchema`), plus DTO modules for the API, automation, appeals, economy, balancer and so on. `index.ts` re-exports everything.

## Event contract

`EventEnvelope` (validated by `eventEnvelope`, a `z.strictObject`): `event_id` (UUIDv7), `version` (starts at 1), `type` (`EventType`), `server_id` (UUID or null for host-scope events), `ts` (ISO-8601 UTC), `actor` (`{ kind: 'user'|'system'|'external'|'player', id } | null`; for `player` the id is an EOS id), `correlation_id` (UUID | null), `payload`. `EVENT_TYPES` in `events.ts` is the authoritative tuple of types; producers and consumers are listed in [architecture/data-flow.md](../../architecture/data-flow.md).

Streams: `events:server:{uuid}` (per server), `events:global` (host-scope), `events:dlq` (dead letters, `MAXLEN ~ 10000`); names come from `STREAM_NAME`. Consumer groups are named `<service>:v<n>` (a few, such as `config-sync` and `diag-flush`, are unversioned); bumping the version starts a fresh group that replays from the tail. Redis Stream ids are the physical order; the UUIDv7 `event_id` is the logical identity.

Idempotency is one Redis layer per group: the consumer skips an event whose `dedup:{group}:{event_id}` key exists, runs the side effect, then `SET`s the key (`EX 86400 NX`, `DEDUP_TTL_SECONDS`) and `XACK`s. A crash between effect and key/ack redelivers the event, so side effects must tolerate a repeat. A failed effect leaves the entry pending with no key, so reclaim retries it. Producers (`worker-log-ingest`, `worker-ban-sync`) set a `dedup:` key under their own group so a replayed log line is not appended twice, released if `XADD` fails. `events` rows rely on their `(event_id, occurred_at)` primary key; `processed_events` is no longer written.

Reclaim: group names, idle thresholds and tick intervals belong to each worker. `reclaimPendingEntries` (`@squad/worker-kit`, used by log-ingest, automation and discord) copies an entry to `events:dlq` and acks it after 10 deliveries; `worker-discord` also acks after `MAX_DELIVERY_ATTEMPTS` (10) failed webhook deliveries; config-sync and diag-flush keep their own sweeps. See [data-flow.md](../../architecture/data-flow.md#reclaim-and-retries).

Upcasting: when a new field becomes required, producers bump `version`, every consumer of both versions applies a read-time `upcast(envelope)` filling v1 defaults, and the upcast is removed a release after all producers are on the new version. Upcast lives per consumer so each moves on its own cadence.

## Testing

`pnpm --filter @squad/shared-types exec vitest run`; no services needed (`test/events.test.ts`, `test/json-boundary.test.ts`, `test/ip-legacy-parity.test.ts`). See [testing.md](../../development/testing.md).

## Troubleshooting

- API 400 with a Zod issue on a field you believe is right: find the schema in `packages/shared-types/src/` and compare. IDs use `uuidString = z.guid()`; request schemas are `z.strictObject`, so any extra key is rejected.
- `eventEnvelope.parse()` throws "Invalid option" on `type`: the producer emits a type missing from `EVENT_TYPES`. Add it there; for a rolling deploy tolerate unknown types with `safeParse`/skip (a handler that throws is retried and dead-lettered after 10 deliveries). Adding a type also breaks exhaustive `switch`es over `EventType`; the type checker finds them.
- `validatePayload('player.connected', ...)` returns `ok: false`: usually `steam_id64` is a number instead of a string (`/^\d{17}$/`), `eos_id` is `''` instead of `null`, or `name` exceeds 128 characters.
