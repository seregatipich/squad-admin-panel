# `shared-types` — API reference

Import paths:

```ts
import { ... } from '@squad/shared-types';          // full barrel
import { ... } from '@squad/shared-types/events';   // event schemas only
import { ... } from '@squad/shared-types/api';      // API DTO schemas only
```

---

## `events.ts`

### Constants

| Export | Type | Description |
|---|---|---|
| `EVENT_TYPES` | `readonly string[]` | 24-element tuple of all event type strings |
| `PAYLOAD_SCHEMAS` | `{ [type]: ZodSchema }` (`satisfies Partial<Record<EventType, ZodType>>`) | Zod schema per event type that has a typed payload; keeps each entry's exact schema type |
| `STREAM_NAME.eventsServer(serverId)` | `string` | `events:server:{serverId}` |
| `STREAM_NAME.eventsGlobal()` | `string` | `events:global` |
| `STREAM_NAME.eventsDlq()` | `string` | `events:dlq` |
| `DEDUP_TTL_SECONDS` | `number` | `86_400` |

### `eventEnvelope` (Zod schema)

Validates the outer `EventEnvelope` wrapper. Strict (no extra keys).

```ts
import { eventEnvelope, type EventEnvelope } from '@squad/shared-types/events';

const envelope = eventEnvelope.parse(rawRedisPayload);
```

Fields: `event_id` (UUID), `version` (positive int), `type` (EventType), `server_id` (UUID | null), `ts` (ISO datetime), `actor` (`{ kind, id }` | null), `correlation_id` (UUID | null), `payload` (unknown).

### `validatePayload(type, payload): { ok: true; data } | { ok: false; errors }`

Validates a payload against the registered schema for the given event type. For a type in `PAYLOAD_SCHEMAS`, `data` is typed as that schema's inferred payload (e.g. `PlayerConnectedPayload`); for any other type it returns `ok: true` with `data: unknown` (forward-compat). Only the log-ingest alt-ban handler calls it (an event whose `player.connected` payload fails validation is ignored); the other worker consumers still narrow `event.payload` with assertions, and wiring validation into all of them would send events from a newer producer to the DLQ, so it stays opt-in.

```ts
const result = validatePayload('player.connected', body);
if (!result.ok) throw new Error(result.errors[0].message);
```

### `DEDUP_KEY(group, eventId): string`

Returns `dedup:{group}:{eventId}`.

### Per-type payload schemas

| Zod schema | EventType(s) | TypeScript type |
|---|---|---|
| `playerConnectedPayload` | `player.connected` | `PlayerConnectedPayload` |
| `playerDisconnectedPayload` | `player.disconnected` | `PlayerDisconnectedPayload` |
| `rconPlayersPolledPayload` | `rcon.players_polled` | `RconPlayersPolledPayload` |
| `matchStateChangedPayload` | `match.started`, `match.ended` | `MatchStateChangedPayload` |
| `serverLifecyclePayload` | `server.ready`, `server.stopped`, `server.crashed` | `ServerLifecyclePayload` |

#### `playerConnectedPayload`

```ts
{ steam_id64: string; eos_id: string | null; name: string; ip: string | null }
```

`steam_id64` is validated as `/^\d{17}$/`; `eos_id` as `/^[a-f0-9]{32}$/`.

#### `playerDisconnectedPayload`

```ts
{ steam_id64: string; eos_id: string | null; reason: string | null }
```

#### `rconPlayersPolledPayload`

```ts
{
  players: Array<{
    steam_id64: string; eos_id: string | null; name: string;
    team_id: number | null; squad_id: number | null;
    is_leader?: boolean; role?: string;
  }>;
  polled_at: string;  // ISO datetime
  latency_ms: number;
}
```

#### `matchStateChangedPayload`

```ts
{ from_state: string; to_state: string; layer: string | null; game_mode: string | null }
```

#### `serverLifecyclePayload`

```ts
{ pid: number | null; reason: string | null; exit_code: number | null }
```

---

## `json-boundary.ts`

Helpers for JSON that arrives from outside the process (external API responses, Redis values, queue fields), so it is validated instead of cast with `as T`.

| Export | Purpose |
|---|---|
| `parseJson(schema, raw, source)` | `JSON.parse` + `schema.safeParse`; returns the schema's output |
| `parseResponseJson(schema, response, source)` | The same for a `fetch` `Response` (reads `response.json()`); accepts anything with a `json()` method |
| `JsonBoundaryError` | Thrown by both. `failure` is `'invalid_json'` or `'schema_mismatch'`; `source` is the label the caller passed. The message lists failing field paths and never echoes payload values |
| `lenientOptional(schema)` | `schema.optional().catch(undefined)` — marks a cosmetic field of an external payload that degrades to absent when missing or of the wrong type |

```ts
const token = await parseResponseJson(z.object({ access_token: z.string().min(1) }), res, 'discord token response');
```

Callers decide what a rejected payload means: the Discord OAuth helpers let `JsonBoundaryError` propagate (the callback route already treats any throw as a failed link), the Steam clients treat it as a failed request and cache nothing, and the Telegram publisher treats an unreadable body as one it can only classify by status code. The consuming package needs `zod` to build the schema.

---

## `plugins.ts`

Contract for the automation worker's plugin/event-hook system (`INT-4`, see `apps/workers/automation`).

### `PLUGIN_PERMISSIONS` / `PluginPermission`

`['events:read', 'events:payload'] as const`. Enforced by the automation worker's dispatcher, not merely documented:

| Permission | Effect if a plugin's manifest omits it |
|---|---|
| `events:read` | The plugin is never dispatched to at all. |
| `events:payload` | The plugin is dispatched to, but `payload` is redacted to `null` in the envelope it receives. |

### `pluginManifest` (Zod schema) / `PluginManifest`

Strict schema for a plugin's manifest:

```ts
{
  id: string;                        // lowercase kebab-case slug, regex-validated, 2-64 chars
  name: string;                      // 1-128 chars
  version: string;                   // 1-32 chars
  subscribedEventKinds: EventType[]; // non-empty; each must be a value from EVENT_TYPES
  requestedPermissions: PluginPermission[]; // subset of PLUGIN_PERMISSIONS
}
```

```ts
import { pluginManifest, type PluginManifest } from '@squad/shared-types';

const manifest: PluginManifest = pluginManifest.parse(rawManifest);
```

### `hasPluginPermission(manifest, permission): boolean`

Returns whether `manifest.requestedPermissions` includes `permission`.

### `PluginHandler` (TS interface, not a Zod schema)

```ts
interface PluginHandler {
  onEvent(envelope: EventEnvelope): void | Promise<void>;
}
```

Invoked once per matching event by the automation worker's dispatcher, under a try/catch and a per-invocation timeout — implementations must not assume they run to completion.

---

## `api.ts`

Zod schemas for API request/response bodies. Import as `@squad/shared-types/api` or via the barrel.

### `uuidString`

`z.string().uuid()` — reusable UUID validator.

### `serverCreateInput`

Input schema for `POST /api/v1/servers`. All required unless noted:

| Field | Type / constraints |
|---|---|
| `display_name` | string, 1–120 chars |
| `slug` | string, regex `/^[a-z0-9][a-z0-9-]{0,63}$/` |
| `description` | string, max 500, nullable, optional |
| `game_port` | int, 1024–65535 |
| `query_port` | int, 1024–65535 |
| `beacon_port` | int, 1024–65535 |
| `rcon_port` | int, 1024–65535 |
| `multihome` | IPv4/IPv6 literal (`z.string().ip()`), default `'0.0.0.0'` — the bridge puts it on the Squad command line |

| `multihome` | IPv4/IPv6 literal (`z.string().ip()`), default `'0.0.0.0'` |
| `max_players` | int, 1–100, default 100 |
| `tickrate` | int, 10–120, default 50 |
| `extra_args` | literal `''`, optional — any other value is rejected (#53) |
| `launch_args_override`, `cpu_affinity`, `cpu_weight`, `niceness`, `memory_high_mb`, `memory_max_mb`, `io_weight` | `null`, optional — a value is rejected: the container is never started with these (#53); `memory_high_mb`/`memory_max_mb` are applied but set after creation through `serverSettingsUpdate` (#157) |

### `serverSettingsUpdate` and `serverSettingsView`

`serverSettingsUpdate` is the body of `PUT /api/v1/servers/:id/settings` (every field optional, unknown keys rejected). Besides the ports (1024–65535, unique), `max_players` (1–100), `tickrate` (10–60), `multihome`, `chat_commands_enabled`, `rules_text` and `archive_logs_to_backup` it carries the container resource limits (#157), each an integer or `null` (= unlimited):

| Field | Constraints | `docker run` flag |
|---|---|---|
| `memory_max_mb` | 256–1 048 576 | `--memory` (+ `--memory-swap`) |
| `memory_high_mb` | 256–1 048 576, not above `memory_max_mb` when both are in the request | `--memory-reservation` |
| `pids_limit` | 64–32 768 | `--pids-limit` |

The bounds are exported as `SERVER_MEMORY_MB_MIN/MAX` and `SERVER_PIDS_LIMIT_MIN/MAX`; `apps/bridge/internal/validate/server.go` repeats them and a test compares the two. `extra_args` (`''`), `cpu_affinity`, `cpu_weight`, `niceness` and `io_weight` still accept only their unset value (#53). `serverSettingsView` (the settings page's reading of `GET /servers/:id` and the PUT response) includes the three limits, defaulting to `null` for an API that predates them.


---

## `rcon-commands.ts`

### `enqueueRconCommand(redis, serverId, { command, args, actorPlayerId? }, requestId?): Promise<void>`

Queues an operator command on `rcon:commands:<serverId>` (`XADD ... MAXLEN ~ RCON_COMMAND_STREAM_MAXLEN`, field `request`), fire-and-forget: it does not wait for or read the result. `redis` is anything with the ioredis `xadd` signature. The request is validated against `rconCommandRequestSchema` first, so arguments longer than `RCON_ARG_MAX_LENGTH` or more than `RCON_ARGS_MAX_COUNT` throw instead of becoming an entry worker-rcon would refuse. `requestId` is the idempotency key worker-rcon executes at most once; a random UUID when omitted. The workers (scheduler, automation, clan-guard, config-sync, log-ingest) use it; the API's `sendRconCommandViaWorker` also sets a deadline field and keeps its own writer.

---

## `rcon-cache.ts`

`rconStatusKey(serverId)`, `rconRosterKey(serverId)` and `rconSquadsKey(serverId)` name the caches `worker-rcon` writes. `parseRconStatusCache(raw)` and `parseRconRosterCache(raw)` parse a raw `GET` value with `rconStatusCache` / `rconRosterCache` (loose Zod objects holding the fields the readers use: `state`, `current_map`, `player_count`, `public_queue`; roster `players[].steam_id64/eos_id`) and return `null` for a missing, non-JSON or wrongly typed value, which readers treat as offline.

---

## `ip.ts`

`parseIpv6Groups(text, parseIpv4Tail)` expands an IPv6 literal (one `::`, optional dotted IPv4 tail, case-insensitive hex) to eight 16-bit groups or `null`; `ipv6GroupsToBigInt(groups)` folds them into a 128-bit integer. Each caller supplies its own IPv4 tail rule and range table: `network-host.ts` (canonical dotted quad), `@squad/shared-config`'s `outbound-url.ts` (leading zeros tolerated) and `banned-ips.ts` (no dotted tail). `test/ip-legacy-parity.test.ts` keeps the three replaced parsers as oracles and compares them on a seeded corpus.

---

## `error-message.ts`

`errorMessage(error: unknown): string` is `error.message` for an `Error` and `String(error)` otherwise (no `Error: ` prefix).
