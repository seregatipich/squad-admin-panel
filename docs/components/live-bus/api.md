# `live-bus` — API reference

## `GET /api/v1/ws/live`

- Permission `server:view` (route `config.permissions`), `audit: false`.
- Auth: cookie session `__Host-sid`, or a Bearer token with the `server:view` scope. A failed auth rejects the upgrade with 401/403.

### Server → client frames

JSON, discriminated by `type`: `{"type":"ping","ts":...}`, any `LiveEvent` (types in `packages/shared-types/src/live-events.ts`), and subscription acks `{"type":"subscribed"|"unsubscribed","events":[...current opt-in set]}`. Core payloads:

```json
{"type":"server.status","ts":"...","data":{"server_id":"uuid","status":"running","source":"reconciler|install|delete"}}
{"type":"server.deleted","ts":"...","data":{"server_id":"uuid","deleted_at":"...","by":"steam_id64|null"}}
{"type":"server.restored","ts":"...","data":{"old_server_id":"uuid","new_server_id":"uuid"}}
{"type":"rcon.status","ts":"...","data":{"server_id":"uuid","state":"connected|connecting|disconnected","player_count":42}}
{"type":"server.events.appended","ts":"...","data":{"server_id":"uuid|null","kinds":["player.connected"]}}
{"type":"bridge.connection","ts":"...","data":{"state":"up|down","down_for_s":12}}
```

`rcon.status` forwards only the headline state and player count; detail comes from REST. `bridge.connection.down_for_s` is `0` on the `down` edge and the outage length on the recovering `up` edge.

### Client → server frames

`{"type":"pong"}`, `{"type":"subscribe","events":[...]}`, `{"type":"unsubscribe","events":[...]}`. Anything else is silently ignored, including non-JSON and a subscription frame whose `events` is not an array of at most 64 non-empty strings of at most 64 characters.

### Event subscriptions

Each modelled type is `broadcast` or `opt_in` (`EVENT_DELIVERY` in `routes/live.ts`; the `Record` type forces a choice for every new `LiveEvent` type).

- `broadcast` types reach every connection, subject to the access filter.
- `opt_in` types (`chat.message`, `combat.event`, `rcon.roster`, `externalban.matched`) and every worker-published type the API union does not model (`banname.matched`, `bansync.*`, `match.*`, ...) reach a socket only between its `subscribe` and `unsubscribe`.
- Subscribing to `chat.message` replays the chat ring buffer (last 100 per server) if the socket has `events:view`; subscribing to `combat.event` replays the combat buffer if it has `combat:view`. Nothing is replayed on connect.
- The web client (`apps/web/src/lib/live-bus.ts`) subscribes to every type a mounted `useLiveSubscription` consumer listens to, reference-counted, and re-sends the set after each reconnect.

### Per-event access

Every frame, live or replayed, first passes `canReceiveLiveEvent` (`lib/live-event-access.ts`); `LIVE_EVENT_REQUIRED_PERMISSION` must list every `LiveEvent` type.

| Event types | Required permission |
|---|---|
| `note.*`, `report.*`, `mark.changed`, `mark_type.changed` | `player:view` |
| `issue.*` | `issue:view` |
| `appeal.*` | `mod:unban` |
| `chat.message`, `vote.ended` | `events:view` |
| `externalban.matched` | `ban_source:view` |
| `alert.triggered` | `trigger:view`; personal seed notifications (`seed.call_sent`, `server.seeding_started`) reach only their `player_id`; `role_expiring` / `subscription_expired` need `can_assign_roles` |
| `combat.*` (including unmodelled) | `combat:view` role flag |
| `session.revoked`, `media.uploaded` | the named player only |
| `server.*`, `rcon.*`, `bridge.connection`, `server.events.appended` | `server:view` |

`server.events.appended` carries only a server id and kinds; the invalidated lists refetch through their own permission-checked routes.

A `chat.message` frame has the speaker's `steam_id64` and `eos_id` set to `null` unless the socket holds `player:view` (see [rbac data visibility](../../architecture/rbac.md#data-visibility-rules)); `redactLiveEventForViewer` applies this to live and replayed frames against the socket's current permissions and copies the frame rather than editing the shared buffered original. The web client falls back to the `player_id` link when ids are `null`.

### Heartbeat, slow clients, revocation

- The server pings every 10 s (`PING_INTERVAL_MS`); no pong within 30 s (`PONG_TIMEOUT_MS`) closes with `4000` `"pong timeout"`.
- A socket whose unsent backlog exceeds 4 MiB (`WS_MAX_BUFFERED_BYTES` in `lib/ws-send.ts`, plugin option `maxBufferedBytes`) is terminated (not closed gracefully, a close frame would queue behind the unread data); the browser sees `1006`, reconnects and re-subscribes.
- A `session.revoked` frame for this socket's own session is sent, then the socket closes with `4001` `"session revoked"`; the player's other sessions stay open.
- Every 30 s (`DEFAULT_REVALIDATE_INTERVAL_MS`, option `revalidateIntervalMs`) the socket re-resolves its session (or API token) and reloads permissions: session/token gone or revoked closes `4001`; no `server:view` (for a `self_service` session: no `panel_access`) closes `4003` `"forbidden"`; otherwise the access filter is refreshed (Bearer connections narrowed via `narrowToTokenScopes`). A re-check that fails because Postgres or Redis is down keeps the socket and retries next tick.

## Fastify decorations

- `app.liveBus.publish(event)`: emits synchronously to in-process subscribers (each in its own `try/catch`; a throwing one is logged as `live-bus: subscriber threw` and does not affect the others), then fires `PUBLISH live-bus <json>` in the background; Redis failures are logged and swallowed. Never throws.
- `app.liveBus.subscribe(cb)`: returns an unsubscribe function; always call it on socket close (the route does, in `socket.on('close')`).

## Redis channels

| Channel | Direction | Payload |
|---|---|---|
| `live-bus` | API replica to API replicas | Full `LiveEvent` JSON (~64 KB max; larger means a producer bug). |
| `rcon:status:changed` | worker-rcon to API (`StatusPublisher.writeStatus`) | `{server_id, state, player_count?}`; the plugin wraps it as `rcon.status` with a fresh `ts`. Published on every state change and whenever a rendered connected-state field changes (player/squad count, map, next layer, mode, queue), not on every refresh. |
| `rcon:refresh` | worker-log-ingest to worker-rcon (`publishRconRefreshHint`) | `{server_id, scopes: ("roster"\|"info")[], reason?}`; re-poll that server now. |

`server.events.appended` does not travel over Redis from a worker: every API replica LISTENs on the Postgres channel `events_appended` (trigger `trg_events_notify_appended`) and publishes the frame locally. Clients refetch `GET /api/v1/events`.
