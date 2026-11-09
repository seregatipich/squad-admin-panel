# `live-bus` — typed WebSocket push channel

Process-local `EventEmitter` plus a Redis `PUB`/`SUB` fan-out, exposed to UI clients via a single authenticated WebSocket: `GET /api/v1/ws/live`. Screens that need near-real-time state (server status, RCON connectivity, bridge liveness) subscribe here instead of polling REST.

## Responsibilities

- Decorate the Fastify app with `app.liveBus.publish(event)` / `app.liveBus.subscribe(cb)`.
- Re-emit local publishes in-process, and re-emit envelopes arriving on the Redis channels `live-bus` and `rcon:status:changed` so other API replicas and workers can broadcast.
- Serve one multiplexed WebSocket route with per-event access filtering, heartbeat (ping every 10 s, drop after 30 s without pong) and continuous re-authorization (see [api](api.md)).

## Limits

- No persistence: durable history lives in `events:server:{id}` Redis Streams and the Postgres `events` table ([shared-types](../shared-types/README.md)).
- No replay on reconnect, except `chat.message` and `combat.event`: the route keeps an in-memory `ServerRingBuffer` per type (last 100 per server, dropped on `server.deleted`) and replays it when a socket subscribes. For other types the web client does one REST refresh on connect.
- Not every event goes to every socket: high-volume types are opt-in via `subscribe` frames, and every frame needs the permission of the REST route serving the same data ([api](api.md#event-subscriptions), [per-event access](api.md#per-event-access)).

## Code location

- Plugin [`apps/api/src/plugins/live-bus.ts`](../../../apps/api/src/plugins/live-bus.ts), route [`routes/live.ts`](../../../apps/api/src/routes/live.ts), access filter [`lib/live-event-access.ts`](../../../apps/api/src/lib/live-event-access.ts).
- API-side producers: [`status-reconciler.ts`](../../../apps/api/src/plugins/status-reconciler.ts) (`server.status` on each reconciled edge), [`bridge-heartbeat.ts`](../../../apps/api/src/plugins/bridge-heartbeat.ts) (`bridge.connection` on up/down edges), [`events-feed.ts`](../../../apps/api/src/plugins/events-feed.ts) (`server.events.appended`, see [flows](flows.md)); server delete/restore routes emit `server.deleted` / `server.restored`.
- Worker producer: [`apps/workers/src/rcon/supervisor.ts`](../../../apps/workers/src/rcon/supervisor.ts) publishes `rcon:status:changed`, which the plugin re-wraps as `rcon.status`.
- The `LiveEvent` union lives in `packages/shared-types/src/live-events.ts` (shared with the web client, `apps/web/src/lib/live-bus.ts`). Adding a variant is backward compatible (clients ignore unknown `type`); removing or renaming one is breaking.

## Usage

```ts
app.liveBus.publish({
  type: 'server.status',
  ts: new Date().toISOString(),
  data: { server_id, status: 'running', source: 'reconciler' },
});
```

`ts` is informational; receivers must not use it for ordering (Redis pub/sub gives no cross-replica order guarantee).

## Troubleshooting

- **Connected but no events**: look for `live-bus: redis subscribe failed; cross-process fan-out disabled` in the API log (Redis unreachable at startup); check `REDIS_URL`; `docker compose restart api` reattaches the subscriber.
- **Close code 4000 every 30 s**: the client is not answering `ping` with `{"type":"pong"}`.
- **Close code 4001 / 4003**: intended; session or token revoked, or `server:view` lost. The client must log in again.
- **Warning `redis client lacks duplicate(); running in single-process mode`**: expected in tests; in production it means `redisPlugin` is no longer registered before `liveBusPlugin`.
- **Event delivered twice on the originating replica**: by design (local emit, then own Redis subscriber); UI updates are last-writer-wins.
- **Bridge banner stuck red**: bridge-heartbeat polls every 5 s; check for `recovered after Ns` in the API log, and that the socket itself did not die.
- **Listener-count warnings**: a consumer subscribed without calling its unsubscribe handle.
- Inspect traffic: `docker compose exec redis sh -c 'REDISCLI_AUTH=$(cat /run/secrets/redis_password) redis-cli SUBSCRIBE live-bus'` (or `rcon:status:changed`).

## Testing

`apps/api/test/live-bus.test.ts` builds a minimal Fastify app with `app.redis = {}` (single-process fallback), `@fastify/websocket`, `liveBusPlugin` and `liveRoutes` on port 0 and drives real `ws` clients; no DB or Redis needed. Upgrade rejection is covered by `test/security/ws-auth-boundary.test.ts`. Cross-process Redis fan-out and the 30 s pong timeout are not covered. See [testing](../../development/testing.md).

## Dependencies

[`api`](../api/README.md) (registers plugin and route), [`workers/rcon`](../workers/rcon/README.md); Redis, `@fastify/websocket`. Consumed by [`web`](../web/README.md).

See also: [api](api.md), [flows](flows.md), [configuration](configuration.md).
