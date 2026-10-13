# worker-rcon

## Purpose

Maintains authenticated Valve-RCON connections to every Squad server whose DB status is `starting` or `running` and that has not been soft-deleted (`deleted_at IS NULL`; deleting a server also sets its status to `stopped`). Polls player, squad, map, and server-info data on a fixed interval, persists player results to Postgres, and publishes events and status keys to Redis.

The dial target is `resolveRconHost(server_credentials.rcon_host)`: `NULL` (panel-hosted container) resolves to `RCON_HOST_DEFAULT` / `127.0.0.1`, a non-NULL value (external server, `servers.runtime='external'`) is used verbatim for both RCON and the A2S query. When a reconcile sees a target whose host, port, password or query port changed (e.g. after `PUT /api/v1/servers/:id/external-connection`), the per-server supervisor is stopped and recreated so the new endpoint is dialled at once; the `rcon.targets.changed` diag event lists those ids under `redialed`.

## Responsibilities

- Reconcile the set of RCON targets against live DB rows every 15 s.
- Open TCP connections and authenticate using the Squad two-packet AUTH quirk, and drop the 7 extra bytes of Squad's broken second reply to the empty probe (a size-10 frame followed by `00 01 00 00 00 00 00`) — only right after that second echo, since a 246-byte chat packet starts with the same bytes — so later responses stay framed; see `protocol.ts`.
- Refresh the roster (`ListPlayers` + `ListSquads`) every 2 s and server info (`ShowServerInfo` + `ShowNextMap`) every 5 s, both RCON-only; run the full DB-backed poll (player upserts, kit time, sessions, seeding, A2S) every 30 s.
- Fill roster and server info immediately after every (re)connect, and re-poll a server at once when a refresh hint arrives on the Redis channel `rcon:refresh` (published by worker-log-ingest on joins, leaves and match boundaries).
- Consume queued P0 operator commands (`AdminBroadcast`, `AdminEndMatch`, `AdminReloadServerConfig`) while the RCON session is connected.
- Write `rcon:status:{serverId}` Redis key (TTL 300 s) after every refresh; publish `rcon:status:changed` only when a rendered field (player/squad count, map, next layer, mode, queue) or the state changes.
- Write `rcon:squads:{serverId}` Redis key (TTL 90 s) after every successful poll.
- Write `rcon:command-result:{requestId}` Redis key (TTL 120 s) after queued operator commands.
- Publish `rcon.connected`, `rcon.disconnected`, `rcon.players_polled` envelopes to `events:server:{serverId}`.
- Hand every parsed in-game chat line to worker-log-ingest on `rcon:chat:{serverId}`, where chat commands, `chat_keyword` automations and `!report` are handled.
- Emit `rcon.connected` / `rcon.auth_failed` / `rcon.disconnected` / `rcon.reconnect_attempt` / `rcon.targets.changed` diag events to the `diag:queue` Redis Stream via `@squad/diag`.
- Upsert `players` and `player_name_history` rows in Postgres.
- Publish `worker:heartbeat:rcon` every 5 s (TTL 30 s) while the reconcile pass and the polling loops of the connected servers make progress (see [api.md](api.md#heartbeat-key-workerheartbeatrcon)).

## What it does not do

- Does not accept arbitrary inbound RCON commands from the panel. The queue is limited to the P0 command allow-list; all other RCON commands remain unsupported here.
- Does not manage container lifecycle or server start/stop.
- Does not decrypt credentials itself; decryption uses `decryptString`/`deserializeBlob` from `@squad/shared-config`, keyed by `APP_ENCRYPTION_KEY`.

## Code location

```
apps/workers/
  src/rcon/
    index.ts          — entry point, reconcile loop, shutdown, createDiag wiring
    supervisor.ts     — RconSupervisor (reconcile, hints); re-exports Target, SupervisorOptions
    supervisor/
      types.ts              — Target, SupervisorOptions
      per-server.ts         — PerServerSupervisor: connect loop, backoff, chat/broadcast ingest
      server-poller.ts      — ServerPoller: roster/info/full-poll refreshes, refresh hints, sessions
      status-publisher.ts   — rcon:status / rcon:roster / rcon:squads writes and live-bus events
      seeding-tracker.ts    — seeding state machine, seeding events and notifications
      squad-history.ts      — squad lifecycle events and the squad-crowns hash
      admin-command-queue.ts — per-connection RconCommandQueue and its Redis connection
      server-events.ts      — lifecycle events on the server stream and diag emits
      a2s-probe.ts          — best-effort A2S status cache
    client.ts         — RconClient (TCP + multi-packet framing)
    commands.ts       — Redis Stream command queue for P0 operator commands
    protocol.ts       — Valve RCON encoder/decoder, RconPacketStream
    parse-list-players.ts
    parse-list-squads.ts
    parse-server-info.ts
    parse-show-next-map.ts
    persist.ts        — upsertPlayers (players + player_name_history)
  test/rcon/
    parse-list-players.test.ts
    parse-list-squads.test.ts
    parse-server-info.test.ts
    parse-show-next-map.test.ts
    protocol.test.ts
    commands.test.ts
    supervisor.test.ts
    supervisor-diag.test.ts
    contract.test.ts
```

## Dependencies

- `@squad/db` — Drizzle client, `servers`, `serverCredentials`, `serverSettings` tables
- `@squad/diag` — `createDiag({ redis, log })` for per-target lifecycle + targets-changed emits to `diag:queue`
- `@squad/shared-config` — `startHeartbeat`, `resolveRconHost`, `redisSinkStream`
- `@squad/shared-types` — `EventEnvelope`, `STREAM_NAME`, RCON command queue contract
- `@squad/worker-kit` — `BoundedChain`, the bounded per-server chat ingestion queue
- `ioredis` — Redis client
- `pino` — structured logging with multistream (stdout + `panel:logs` Redis sink)

## Components that depend on it

- API — reads `rcon:status:{id}` to build the per-server RCON status response and writes `rcon:commands:{id}` for P0 operator commands.
- Web — displays RCON state badge from the API.

## Components it depends on

- `packages/db` — schema + migrations
- `packages/shared-config` — heartbeat, metrics, log sink
- `packages/shared-types` — event envelope shapes

## Related docs

- [api.md](./api.md)
- [data-model.md](./data-model.md)
- [flows.md](./flows.md)
- [configuration.md](./configuration.md)
- [testing.md](./testing.md)
- [troubleshooting.md](./troubleshooting.md)
