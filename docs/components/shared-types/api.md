# `shared-types` — API reference

```ts
import { ... } from '@squad/shared-types';          // full barrel
import { ... } from '@squad/shared-types/events';   // event schemas only
import { ... } from '@squad/shared-types/api';      // API DTO schemas only
```

Field lists and constraints are in the source modules under [`packages/shared-types/src/`](../../../packages/shared-types/src/); this page records behavior.

## `events.ts`

- `EVENT_TYPES`, `PAYLOAD_SCHEMAS` (Zod schema per type that has a typed payload), `STREAM_NAME.eventsServer(serverId)` / `eventsGlobal()` / `eventsDlq()` (`events:server:{id}`, `events:global`, `events:dlq`), `DEDUP_TTL_SECONDS` (86 400), `DEDUP_KEY(group, eventId)` (`dedup:{group}:{eventId}`).
- Typed payload schemas: `playerConnectedPayload` (`steam_id64` string `/^\d{17}$/`, `eos_id` `/^[a-f0-9]{32}$/` or null, `name`, `ip`), `playerDisconnectedPayload` (`steam_id64` is null for events read from the log: the disconnect line names only the EOS id), `rconPlayersPolledPayload` (`players[]`, `polled_at`, `latency_ms`; newer entries carry `player_count` only), `matchStateChangedPayload` (`match.started`/`match.ended`), `serverLifecyclePayload` (`server.ready|stopped|crashed`).
- `validatePayload(type, payload)` returns `{ ok: true, data } | { ok: false, errors }`. For a type with a registered schema `data` is typed; any other type returns `ok: true` with `data: unknown` (forward compatibility). Only the log-ingest alt-ban handler calls it (an invalid `player.connected` is ignored); other consumers narrow `event.payload` with assertions, because validating everywhere would send events from a newer producer to the DLQ.

## `json-boundary.ts`

Validates JSON from outside the process (external APIs, Redis values) instead of casting.

- `parseJson(schema, raw, source)` is `JSON.parse` + `safeParse`; `parseResponseJson(schema, response, source)` does the same for anything with a `json()` method.
- Both throw `JsonBoundaryError` with `failure` `'invalid_json'` or `'schema_mismatch'` and the caller's `source` label; the message lists failing field paths and never echoes payload values.
- `lenientOptional(schema)` is `schema.optional().catch(undefined)` for cosmetic fields that degrade to absent.
- Callers decide the meaning of a rejection: Discord OAuth helpers let it propagate (the callback route treats any throw as a failed link), Steam clients treat it as a failed request and cache nothing. The consuming package needs `zod`.

## `api.ts` and `server-settings.ts`

- `uuidString` is `z.guid()`. Request schemas are `z.strictObject`; failures reach the client as 400 with an `issues` array.
- `serverCreateInput` (`POST /api/v1/servers`): ports 1024-65535, `slug` `/^[a-z0-9][a-z0-9-]{0,63}$/`, `max_players` 1-100 (default 100), `tickrate` 10-120 (default 50), `multihome` an IP literal (default `0.0.0.0`, goes on the Squad command line). `extra_args` accepts only `''`; `launch_args_override`, `cpu_affinity`, `cpu_weight`, `niceness`, `io_weight` accept only `null`, because the container is never started with them.
- `serverSettingsUpdate` (`PUT /api/v1/servers/:id/settings`; every field optional, unknown keys rejected; ports unique; `tickrate` 10-60) also carries container limits, each an integer or `null` (unlimited): `memory_max_mb` (`--memory` plus `--memory-swap`), `memory_high_mb` (`--memory-reservation`, not above `memory_max_mb` when both are sent) and `pids_limit` (`--pids-limit`). Bounds are exported as `SERVER_MEMORY_MB_MIN/MAX` and `SERVER_PIDS_LIMIT_MIN/MAX`; `apps/bridge/internal/validate/server.go` repeats them and a test compares the two. `serverSettingsView` includes the three limits, defaulting to `null`.

## `rcon-commands.ts`

`enqueueRconCommand(redis, serverId, { command, args, actorPlayerId? }, requestId?)` queues an operator command on `rcon:commands:<serverId>` (`XADD ... MAXLEN ~ RCON_COMMAND_STREAM_MAXLEN`, field `request`), fire-and-forget. The request is validated against `rconCommandRequestSchema` first, so more than `RCON_ARGS_MAX_COUNT` args or any longer than `RCON_ARG_MAX_LENGTH` throw instead of becoming an entry worker-rcon would refuse. `requestId` is the idempotency key worker-rcon executes at most once (random UUID when omitted). Used by scheduler, automation, clan-guard, config-sync and log-ingest; the API's `sendRconCommandViaWorker` also sets a deadline field and keeps its own writer.

## `rcon-cache.ts`

`rconStatusKey`, `rconRosterKey`, `rconSquadsKey` name the caches worker-rcon writes. `parseRconStatusCache` / `parseRconRosterCache` parse a raw `GET` value with loose Zod objects and return `null` for a missing, non-JSON or wrongly typed value, which readers treat as offline.

## `ip.ts`, `error-message.ts`

`parseIpv6Groups(text, parseIpv4Tail)` expands an IPv6 literal (one `::`, optional dotted IPv4 tail) to eight 16-bit groups or `null`; `ipv6GroupsToBigInt` folds them into a 128-bit integer. Callers supply their own IPv4 tail rule and range table (`network-host.ts`, shared-config `outbound-url.ts` and `banned-ips.ts`); `test/ip-legacy-parity.test.ts` compares against the three replaced parsers on a seeded corpus. `errorMessage(error)` is `error.message` for an `Error`, else `String(error)`.
