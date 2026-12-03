# `shared-types` — API reference

```ts
import { ... } from '@squad/shared-types';              // barrel
import { ... } from '@squad/shared-types/events';       // event schemas
import { ... } from '@squad/shared-types/live-events';  // the live-bus frame union
```

Field lists and constraints are in the source modules under [`packages/shared-types/src/`](../../../packages/shared-types/src/); this page records behaviour.

## `events.ts`

- `EVENT_TYPES`, `PAYLOAD_SCHEMAS` (a Zod schema per type that has a typed payload), `STREAM_NAME`, `DEDUP_TTL_SECONDS`, `DEDUP_KEY(group, eventId)` (kept because the backend's event envelope is shared verbatim).
- Typed payload schemas: `playerConnectedPayload` (`steam_id64` string `/^\d{17}$/`, `eos_id` `/^[a-f0-9]{32}$/` or null, `name`, `ip`), `playerDisconnectedPayload`, `rconPlayersPolledPayload`, `matchStateChangedPayload`, and the others listed in the source.
- `validatePayload(type, payload)` returns `{ ok: true, data } | { ok: false, errors }`. A type without a registered schema returns `ok: true` with `data: unknown` (forward compatibility).

## `live-events.ts`

The `LiveEvent` union carried by `wss://<origin>/api/v1/ws/live`, with a discriminant per event; `apps/web/src/lib/live-bus.ts` narrows on it.

## `players.ts`, `servers.ts`, `server-settings.ts`

Row shapes of `GET /api/v1/players`, `GET /api/v1/servers` and the server settings routes, declared once so a backend change is a compile error on the web side. Timestamps are ISO strings, the JSON the client receives. `server-settings.ts` also exports the bounds the settings form validates against (`SERVER_MEMORY_MB_MIN` and friends).

## `squad-crowns.ts`

`squadCrownsKey(serverId)` and `squadCrownSchema`: the crown marker a roster row shows.

## `url.ts`

A Zod string schema for URLs rendered as an `href` (evidence links): only `http:` and `https:` pass, so `javascript:` and `data:` are refused at the validation boundary rather than relying on the renderer.
