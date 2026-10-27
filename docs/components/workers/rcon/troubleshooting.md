# worker-rcon — Troubleshooting

## AUTH fails right after server start

`rcon:status:{id}` stays `connecting`; logs show `rcon auth rejected` or `rcon connect timeout`. Squad binds RCON several seconds after the process starts, before which the DB row may already be `running`. The 1 s to 60 s backoff covers it; confirm a rising `backoffMs` in the status key.

## AUTH times out (5 s) on every attempt

Squad sends an empty `SERVERDATA_RESPONSE_VALUE` (id 0) before the real `SERVERDATA_AUTH_RESPONSE`; the client ignores the dummy. If Squad changed the sequence, update `client.ts:authenticate`. Check: `docker compose logs worker-rcon --since 5m | grep 'rcon auth'`.

## `rcon:status:{id}` is absent but the server is running

The API shows `not_polled`. Causes: the worker crashed (check `worker:heartbeat:rcon`); `servers.status` is not `starting`/`running`; the 300 s TTL expired without a successful poll (look for `ListPlayers poll failed`).

## Reconnect loop: `tearing down rcon client after 3 consecutive poll failures`

The server is overloaded or `exec()` times out (10 s). Check container CPU and `rcon:status:{id}.tickrate_rt`.

## No rows in `players`

Check `rcon:status:{id}.state = "connected"` with a recent `last_poll_at`, then that `DATABASE_URL` in the worker container points at the running Postgres. A set `roster_parse_error` also suppresses upserts (below).

## Worker exits with `APP_ENCRYPTION_KEY must decode to 32 bytes`

Generate a key with `openssl rand -base64 32`, update `.env`, restart.

## Roster is empty but the server is full

`rcon:status:{id}` has `roster_parse_error` set, `player_count` / `squad_count` are `null`, and logs say `ListPlayers reply has rows but none parsed`, `... has rows the parser dropped`, or `ListPlayers roster is shorter than the server reported` (or the `ListSquads` variants); the same appears as diag `rcon.roster_distrusted`.

Cause: a Squad update changed the `ListPlayers` / `ListSquads` layout and the strict parsers (`parse-list-players.ts`, `parse-list-squads.ts`) no longer match. The warning's `sample` shows the new layout with every value masked. For the short-roster variant (`parsed` vs `reported`), a one-off is a cut-off reply that the next refresh fixes; a permanent gap means `PlayerCount_I` counts players `ListPlayers` does not list (e.g. still loading), which the 10 % slack should absorb, so report it with both numbers.

Fix: extend the parser regex to accept the new fields (keep the old layout) and add the sample as a fixture. Meanwhile the panel keeps the last good roster and does not close sessions or emit squad events.

## `a2s:status` says unavailable

`a2s:status:{id}` is `{ "visible": null, "reason": "timeout" }` while RCON is `connected`: nothing answers on the UDP query port. RCON uses another socket, so the server is up; the game process may not service its query socket, or a firewall drops UDP. `refused_address` means the host resolved to a loopback, link-local, unspecified or non-allowlisted private address. The panel shows a warning on the query-port row with the last answer time, not an offline server. Check `ss -ulnp | grep <query port>` on the game host: a full `Recv-Q` that never drains means the process does not read the socket.

## Useful commands

```bash
redis-cli GET rcon:status:<uuid>
redis-cli GET worker:heartbeat:rcon
docker compose logs worker-rcon -f --since 2m
redis-cli XREVRANGE events:server:<uuid> + - COUNT 10
```

## A server that allows one RCON connection, shared with another tool

On a host that accepts a single RCON connection, a second client (another admin tool, a manual session) kicks the panel's connection, the panel redials, and the two fight over the socket: `rcon.disconnected` with `remote-close` every few seconds and connections that die before their first poll. The panel no longer treats this as players leaving: open `player_sessions` stay open across the reconnects, the first roster after each one closes only the players who are gone, and the sessions are closed only if RCON stays unobservable for 120 s (`sessionOutageCapMs`; diag `rcon.sessions_closed`). Each recovery that found open sessions emits diag `rcon.sessions_resumed` with `resumed`, `closed`, `outageMs`, `origin` and `disconnectReason`. Count deploys per server as the events with `origin = 'worker-start'`; `origin = 'reconnect'` events are kicks, dropped sockets and game restarts, and `disconnectReason` names the socket event behind them. A deploy over a server with no open session emits no event, so the count equals the deploys only for servers that had players online. After three consecutive authenticated connections that die young, diag `rcon.displaced` is raised once and the per-cycle `rcon.reconnect_attempt` diag and disconnect warnings stop (`rcon.disconnected` is still emitted every cycle) while the redial continues; the episode ends once a connection stays up for 60 s or a dial fails. Presence and live roster stay stale while the other tool holds the connection, so stop the other client when the panel must see the server, or pause the panel's connection instead (below). The same applies to a worker restart or a deploy: sessions are carried across by the `rcon:presence:observed:{id}` marker (see [data-model.md](data-model.md)).

## Pausing the panel's RCON connection for another tool

Server settings, "Пауза RCON" (needs `server:rcon_pause` and the `manageserver` squad permission) pauses the worker's connection for 15 minutes to 4 hours; the server page shows "RCON приостановлен до HH:MM (оператор)" with "Возобновить". `GET rcon:pause:<uuid>` shows the stored pause and `TTL rcon:pause:<uuid>` the seconds left; `rcon:status:<uuid>` reads `paused`. A pause applies within about a second (15 s if the `rcon:pause:changed` message was missed). It lifts itself at the deadline; deleting the key by hand has the same effect as `DELETE` at the next reconcile pass. While it lasts, chat is not archived and operator commands fail with `rcon_paused`; the worker never dials the server.

## Commands the worker never ran

Diag `rcon.command_not_sent` (`reason` `stale`, `expired` or `not_connected`) counts commands that were dropped before they reached the game: queued longer than 45 s, past the producer's deadline, or read while the client was not connected. Producers that read results (clan-guard warn, connect-time kicks) re-send such a command once; the others do not know it was dropped.
