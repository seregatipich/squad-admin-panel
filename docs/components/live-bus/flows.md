# `live-bus` — flows

Producers (`status-reconciler`, `bridge-heartbeat`, server delete/restore routes, `events-feed`) call `app.liveBus.publish`; `worker-rcon` publishes `rcon:status:changed` to Redis.

## Publish and cross-replica fan-out

1. `publish(event)` fires the local `EventEmitter` synchronously: every WS handler subscribed via `liveBus.subscribe` writes the frame to its socket.
2. The plugin then publishes the JSON on Redis `live-bus` (fire-and-forget; failure is logged, in-process subscribers were already served).
3. Every replica's subscriber, including the originating one, receives it and re-emits locally. The originating replica therefore delivers the event twice, which is benign because UI updates are last-writer-wins on primitives.
4. Every frame read from Redis is validated first (`type`/`ts` strings, `data` object; `rcon:status:changed` needs `server_id` and `state`); malformed frames are logged and dropped.

Without Redis (outage), publishes still reach in-process subscribers; events emitted while Redis was down are lost cross-replica (no replay), so the UI treats the WS as best-effort and refreshes REST on focus. ioredis reconnects with backoff and re-subscribes automatically.

## RCON status

`StatusPublisher.writeStatus` `SET`s `rcon:status:{server_id}` (TTL 300 s, source of truth) and publishes `{server_id, state, player_count?}` to `rcon:status:changed`; each replica wraps it as `rcon.status`. A failed publish leaves the SET intact; the UI's REST fallback poll (every 120 s) catches drift.

## Bridge connectivity

`bridge-heartbeat` pings every 5 s and emits only on edges: `down` with `down_for_s: 0`, then `up` with `down_for_s = round((now - lastDownAt)/1000)`.

## Events appended

`events-feed` LISTENs on Postgres `events_appended` and emits `server.events.appended {server_id, kinds}`, coalesced per server over 250 ms.

## Socket lifecycle

1. Upgrade passes the `auth` plugin's `onRequest` hook (401 without session, 403 without `server:view`).
2. The route subscribes to `liveBus`, starts the 10 s ping and the 30 s revalidation timers, and forwards events through the access filter.
3. Pong, pong-timeout (`4000`), own-session revocation (`4001`) and revalidation (`4001`/`4003`) behave as in [api](api.md#heartbeat-slow-clients-revocation).
4. On `close` the route clears both timers and calls the unsubscribe handle.

## Shutdown

`onClose`: `UNSUBSCRIBE live-bus rcon:status:changed`, `subscriber.quit()`, `emitter.removeAllListeners()`.
