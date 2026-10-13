# `live-bus` — typed WebSocket push channel

Process-local `EventEmitter` plus a Redis `PUB`/`SUB` fan-out, exposed to UI clients via a single authenticated WebSocket: `GET /api/v1/ws/live`. Every panel screen that needs near-real-time state (server status, RCON connectivity, bridge liveness) subscribes here instead of polling REST.

## Responsibilities

- Decorate the Fastify app with `app.liveBus.publish(event)` and `app.liveBus.subscribe(cb)`.
- Re-emit local publishes so same-process subscribers see them without round-tripping through Redis.
- Subscribe to the Redis channels `live-bus` and `rcon:status:changed` and re-emit any envelope they carry as `LiveEvent` frames so other API replicas and external workers can broadcast.
- Serve a single multiplexed WebSocket route that forwards every emitted event to every connected, authenticated client.
- Heartbeat the socket: server-side ping every 10 s, drop the socket if no client pong arrives within 30 s.
- Keep each socket's authorization current (#12): close it server-side (code `4001`) when its own session is revoked, and re-check the session / API token and the player's permissions every 30 s — a vanished session or token closes with `4001`, a lost `server:view` with `4003`, and the per-event access filter follows the fresh permissions.

## What this component does NOT do

- It does NOT persist events. The event stream is a transient hot path; durable history lives in `events:server:{id}` Redis Streams + Postgres `events` table (see the [shared-types](../shared-types/README.md) component).
- It does NOT push every event to every socket: high-volume and consumer-less types (`chat.message`, `combat.event`, `rcon.roster`, `externalban.matched`, and any worker type the API union does not model) are opt-in per socket via a `subscribe` frame (see [API reference](api.md#event-subscriptions-69)).
- It does NOT replay missed events on reconnect, **except** `chat.message` and `combat.event`: the route keeps an in-memory `ServerRingBuffer` per type (last 100 per server, dropped on `server.deleted`) and replays its tail when a socket subscribes to that type. Every other event type starts from the next published event onward; the web client falls back to a single REST refresh on connect for those.
- It does NOT let `server:view` alone see privileged data: every frame (live and replayed) needs the permission the REST route serving the same data requires — notes, reports and marks `player:view`, issues `issue:view`, appeals `mod:unban`, chat and votes `events:view` (chat speaker `steam_id64`/`eos_id` are nulled without `player:view`), rule alerts `trigger:view`, external-ban matches `ban_source:view`, every `combat.*` frame `combat:view` (see [Per-event access](api.md#per-event-access)).

## Code location

- Plugin: [`apps/api/src/plugins/live-bus.ts`](../../../apps/api/src/plugins/live-bus.ts)
- Route: [`apps/api/src/routes/live.ts`](../../../apps/api/src/routes/live.ts)
- Per-event access filter: [`apps/api/src/lib/live-event-access.ts`](../../../apps/api/src/lib/live-event-access.ts)
- Producers (server-side):
  - [`apps/api/src/plugins/status-reconciler.ts`](../../../apps/api/src/plugins/status-reconciler.ts) — `server.status` on every reconciled state edge.
  - [`apps/api/src/plugins/bridge-heartbeat.ts`](../../../apps/api/src/plugins/bridge-heartbeat.ts) — `bridge.connection` on `up`↔`down` edges.
  - [`apps/api/src/plugins/events-feed.ts`](../../../apps/api/src/plugins/events-feed.ts) — `server.events.appended` `{server_id, kinds}` whenever rows land in `events` (Postgres `LISTEN events_appended`, coalesced per server over 250 ms).
- Producers (worker-side):
  - [`apps/workers/src/rcon/supervisor.ts`](../../../apps/workers/src/rcon/supervisor.ts) — Redis `PUBLISH rcon:status:changed` on every status write; the API plugin re-wraps it as `rcon.status`.
- Test: [`apps/api/test/live-bus.test.ts`](../../../apps/api/test/live-bus.test.ts)

## Dependencies

- In: [`api`](../api/README.md) (registers the plugin and route), [`workers/rcon`](../workers/rcon/README.md) (publishes status changes).
- Out: Redis (pub/sub), `node:events`, `@fastify/websocket`.

## Components that depend on it

- [`web`](../web/README.md) — the UI subscribes through the WS for instant status updates and renders a connection banner from `bridge.connection`.

## Basic usage

Server-side:

```ts
app.liveBus.publish({
  type: 'server.status',
  ts: new Date().toISOString(),
  data: { server_id, status: 'running', source: 'reconciler' },
});
```

Client-side (browser):

```ts
const ws = new WebSocket('wss://admin.example/api/v1/ws/live');
ws.addEventListener('message', (msg) => {
  const event = JSON.parse(msg.data);
  if (event.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
  else router.dispatch(event);
});
```

## See also

- [API reference](api.md) — wire format for every `LiveEvent` variant.
- [Data model](data-model.md) — envelope shape, channel layout.
- [Flows](flows.md) — producer → bus → consumer paths.
- [Configuration](configuration.md) — Redis channel names, ping/timeout constants.
- [Testing](testing.md) — the vitest suite + manual WS verification.
- [Troubleshooting](troubleshooting.md) — banner stuck red, missed events, dropped sockets.
