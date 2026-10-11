# `shared-types` — Zod schemas and types

Single source of truth for cross-component contracts. Importable from anywhere in the workspace as `@squad/shared-types`.

## Responsibilities

- The canonical `EventEnvelope` and per-`type` payload schemas (Redis Streams contract).
- Auth-related DTOs (login request, session detail).
- Server / install / config / RCON-status DTOs used by both API and web.
- The plugin manifest/permission/handler contract for the automation worker's event-hook system (`INT-4`).

## Files

- [`packages/shared-types/src/events.ts`](../../../packages/shared-types/src/events.ts) — `EventEnvelope`, `EVENT_TYPES`, per-type payload schemas.
- [`packages/shared-types/src/squad-crowns.ts`](../../../packages/shared-types/src/squad-crowns.ts) — `rcon:squad-crowns:{serverId}` key helper, TTL and `squadCrownSchema`.
- [`packages/shared-types/src/plugins.ts`](../../../packages/shared-types/src/plugins.ts) — `pluginManifest`, `PLUGIN_PERMISSIONS`, `PluginHandler`, `hasPluginPermission`.
- [`packages/shared-types/src/live-events.ts`](../../../packages/shared-types/src/live-events.ts) — the `LiveEvent` union the WebSocket carries, imported by the API and the web client.
- `packages/shared-types/src/index.ts` re-exports everything; the other modules in `packages/shared-types/src/` (API DTOs, automation, appeals, economy, balancer, and so on) are listed by `ls`.

## Usage

```ts
import { eventEnvelope, type EventEnvelope } from '@squad/shared-types';

const parsed = eventEnvelope.parse(redisFrame);
```

## See also

- [Data model](data-model.md) — the full event envelope and currently-defined types.
