# worker-rcon

Maintains authenticated Valve-RCON connections to every Squad server whose DB status is `starting` or `running` and that is not soft-deleted (`deleted_at IS NULL`). Polls players, squads, map and server info, persists player results to Postgres, and publishes events and status keys to Redis.

The dial target is `resolveRconHost(server_credentials.rcon_host)`: `NULL` (panel-hosted container) resolves to `RCON_HOST_DEFAULT` / `127.0.0.1`; a non-NULL value (external server, `servers.runtime='external'`) is used verbatim for RCON and A2S. When a reconcile sees a changed host, port, password or query port (e.g. after `PUT /api/v1/servers/:id/external-connection`), the per-server supervisor is stopped and recreated; the `rcon.targets.changed` diag event lists those ids under `redialed`.

## Responsibilities

- Reconcile RCON targets against live DB rows every 15 s.
- Authenticate using the Squad two-packet AUTH quirk and drop the 7 extra bytes of Squad's broken second reply to the empty probe (a size-10 frame followed by `00 01 00 00 00 00 00`), only right after that second echo, since a 246-byte chat packet starts with the same bytes (`protocol.ts`).
- Refresh the roster (`ListPlayers` + `ListSquads`) every 2 s and server info (`ShowServerInfo` + `ShowNextMap`) every 5 s, both RCON-only; run the full DB-backed poll (player upserts, kit time, sessions, seeding, A2S) every 30 s. Refresh at once after every (re)connect and on a hint from the Redis channel `rcon:refresh` (published by worker-log-ingest on joins, leaves and match boundaries).
- Consume queued P0 operator commands (`AdminBroadcast`, `AdminEndMatch`, `AdminReloadServerConfig`) while the session is connected.
- Write `rcon:status:{id}`, `rcon:squads:{id}`, `rcon:command-result:{requestId}`; publish `rcon:status:changed` only when a rendered field or the state changes; publish `rcon.connected`, `rcon.disconnected`, `rcon.players_polled` and squad envelopes to `events:server:{id}` ([api.md](api.md)).
- Hand every parsed in-game chat line to worker-log-ingest on `rcon:chat:{id}` (chat commands, `chat_keyword` automations, `!report`).
- Emit lifecycle diag events to `diag:queue` via `@squad/diag`.
- Upsert `players`, `player_name_history`, `player_sessions` ([data-model.md](data-model.md)).
- Publish `worker:heartbeat:rcon` every 5 s while the reconcile pass and the connected servers' polling loops make progress.

Not in scope: arbitrary inbound RCON commands (only the P0 allow-list), container lifecycle. Credentials are decrypted with `decryptString`/`deserializeBlob` from `@squad/shared-config`, keyed by `APP_ENCRYPTION_KEY`.

## Code location

`apps/workers/src/rcon/`: `src/index.ts` (entry, reconcile loop), `src/supervisor.ts` + `src/supervisor/` (`per-server.ts` connect loop and backoff, `server-poller.ts` refreshes and sessions, `status-publisher.ts` status/roster/squads writes, `seeding-tracker.ts`, `squad-history.ts`, `admin-command-queue.ts`, `a2s-probe.ts`), `client.ts` (TCP and framing), `commands.ts` (command queue), `protocol.ts`, `parse-*.ts`, `persist.ts`; tests in `test/rcon/`.

Dependencies: `@squad/db`, `@squad/diag`, `@squad/shared-config`, `@squad/shared-types`, `@squad/worker-kit` (`BoundedChain`), `ioredis`, `pino`. The API reads `rcon:status:{id}` and writes `rcon:commands:{id}`; the web shows the RCON state badge via the API.

Related: [api.md](./api.md), [data-model.md](./data-model.md), [flows.md](./flows.md), [configuration.md](./configuration.md), [testing.md](./testing.md), [troubleshooting.md](./troubleshooting.md).
