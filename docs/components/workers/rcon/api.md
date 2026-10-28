# worker-rcon — API surface

The worker has no HTTP surface. Its public contracts are Redis keys and stream entries.

## Redis key: `rcon:status:{serverId}`

Written by `StatusPublisher.writeStatus()` after every state transition and successful poll. TTL 300 s; absence means the server is not polled (the API returns `{ state: "not_polled" }`, the UI renders "— (сервер не запущен)").

```json
{
  "state": "connected" | "connecting" | "disconnected" | "paused",
  "ts": "<ISO-8601>",
  "player_count": 42,
  "last_poll_at": "<ISO-8601>",
  "tickrate_rt": 49.5,
  "current_map": "CAF_Goose_Bay_AAS_v1",
  "next_level": "Fallujah",
  "next_layer": "Fallujah_RAAS_v1",
  "game_mode": "AAS",
  "squad_count": 12,
  "licensed_server": true,
  "password_protected": false,
  "backoffMs": 2000,
  "reason": "reconnect-backoff"
}
```

`player_count` through `roster_parse_error` are present only when `state = "connected"`; `backoffMs` and `reason` only when `state = "connecting"`. While an operator pause is in force the state is `paused` and the blob carries `until` (ISO deadline), `by_player_id`, `by_name` and `reason` (what the operator gave, or `null`); every reader that branches on `connected` treats it as "no connection", and the web renders it as a warning, never as an outage.

## Redis key: `rcon:pause:{serverId}` (#194)

Written by the API (`PUT /api/v1/servers/:id/rcon-pause`), read by `worker-rcon` on every reconcile pass (one `MGET` for all live servers) and on a message of the channel `rcon:pause:changed` (payload: the server id; the worker re-reads the key, so a message cannot pause anything by itself). The key's TTL is the deadline, capped at 240 minutes, and the worker clamps a hand-edited `until` to `now + 240 min`.

```json
{ "until": 1793000000000, "set_at": 1792998200000, "by_player_id": "<uuid>", "by_name": "Operator", "reason": "maintenance" }
```

`until` and `set_at` are epoch milliseconds. A missing, malformed or expired value means "no pause" (`parseRconPause` in `@squad/shared-types`). The key is additive: the previous release ignores it and reconnects.

- `licensed_server` / `password_protected` come from `LICENSEDSERVER_b` / `Password_b` of `ShowServerInfo` and are omitted while the reply lacks them. Squad 10.x lists servers through EOS sessions and its game process never logs on to Steam, so it does not answer A2S on the query port; a licensed server is what the in-game browser lists, and the server page uses these flags instead of the A2S answer for the "Порт запросов" row.
- `roster_parse_error` is `null` normally, or `["players"]` / `["squads"]` / both when the `ListPlayers` / `ListSquads` reply listed rows the parser did not read (none or only some), or, for `players`, when the list is shorter than the `ShowServerInfo` player count by more than `max(3, 10 %)` (the count is ignored once 15 s old). The matching `player_count` / `squad_count` are then `null` (unknown, not 0), `rcon:roster` / `rcon:squads` keep their last good value, and the poll skips everything derived from the list (player upserts, kit time, sessions, `rcon.players_polled`, seeding, squad history). The worker logs a warning with a redacted sample (field names and numbers only, never ids or names) and emits diag `rcon.roster_distrusted`, each at most once a minute per distinct problem. A `ShowServerInfo` reply with no map name and a `ShowNextMap` reply in an unknown format are logged the same way (`problem: server_info`, `problem: next_map`); the sentence `Next map is not defined` is a normal "no next layer" reply and parses to null level and layer.

## Redis key: `a2s:status:{serverId}`

Best-effort A2S_INFO query of the query port, written by the full poll (30 s), TTL 90 s.

```json
{ "visible": true, "server_name": "...", "map": "...", "players": 42, "max_players": 100,
  "latency_ms": 31, "queried_at": "<ISO-8601>", "last_success_at": "<ISO-8601>" }
```

After three consecutive probes without an answer: `{ "visible": null, "reason": "timeout", "queried_at": "...", "last_success_at": "<ISO-8601> | null" }`.

`visible` is what the server reported (`false` = answered and says it is not listed); `null` means no answer and says nothing about visibility. `reason` is `timeout`, `dns_error`, `refused_address`, `socket_error` or `bad_response`. `last_success_at` survives a worker restart while the previous entry is cached. `GET /api/v1/servers` and `/servers/{id}` normalise a legacy `visible: false, reason: "timeout"` to `visible: null`. For an external server the host is resolved with `dns.lookup({ all: true })` right before the query and refused (`refused_address`) when any answer is loopback, link-local, unspecified or a private range outside `EXTERNAL_HOST_PRIVATE_ALLOWLIST`; the query goes to the address that was checked, never to the hostname again.

## Redis stream: `rcon:chat:{serverId}`

Every parsed in-game chat line, for worker-log-ingest: `XADD rcon:chat:{id} MAXLEN ~ 2000 * entry <json>` with `{ v: 1, ts, channel, eos_id, steam_id64, player_name, message }`. Best-effort and independent of the `chat_messages` archive write.

## Redis key: `rcon:squads:{serverId}`

Written after every successful poll and roster refresh, TTL 90 s.

```json
{
  "server_id": "<uuid>",
  "polled_at": "<ISO-8601>",
  "squads": [
    { "team_id": 1, "team_name": "United States Army", "squad_id": 2, "name": "INF", "size": 9,
      "locked": false, "creator_name": "Alpha", "creator_eos_id": "<eos>",
      "creator_steam_id64": "76561198012345678", "is_command_squad": false }
  ]
}
```

## Redis stream: `rcon:commands:{serverId}`

Consumed by `RconCommandQueue` only while the supervisor has an authenticated session. The API writes P0 operator commands here first and uses direct TCP RCON only when the worker is not connected or the stream write fails before acceptance. Consumer group `worker-rcon:commands:v1`.

Entry: field `request` with JSON `{ request_id, command, args?, actor_player_id?, enqueued_at? }`, plus optional field `deadline_at` (ISO-8601, `RCON_COMMAND_DEADLINE_FIELD`): the API sets it to the end of its result wait; past it the worker stores `ok:false`, `error: "expired"` and `XACK`s without executing. It sits outside `request` so an older worker's strict schema still parses the request.

Validation is narrow: `AdminBroadcast` requires exactly one non-empty message argument, max 300 chars, no CR/LF/NUL; `AdminEndMatch` and `AdminReloadServerConfig` take no args; the squad actions take plain numbers: `AdminForceTeamChangeById <id>` and `AdminRemovePlayerFromSquadById <id>` exactly one whole number of at most four digits, `AdminDisbandSquad <team> <index>` a team of `1` or `2` and an index of the same shape; anything else is rejected with an error result. The squad actions are in `RCON_SQUAD_ACTION_COMMANDS`, outside `RCON_OPERATOR_COMMANDS`, so automation rules, scheduled tasks and chat commands cannot plan them.

## Redis key: `rcon:command-result:{requestId}`

TTL 120 s. Shape `{ ok, server_id, request_id, command, response, completed_at, duration_ms }`; failures use `ok: false` and `error` instead of `response`. Pending entries are reclaimed with `XAUTOCLAIM` after 60 s idle; if this key already exists the worker only acknowledges.

## Redis hash: `rcon:squad-crowns:{serverId}`

One field per squad creator (EOS id) who gave up command of a squad they created in the current match, written by `trackSquads`. TTL `SQUAD_CROWNS_TTL_SECONDS` (6 h) refreshed on every write; deleted on a match reset. Contract: `packages/shared-types/src/squad-crowns.ts`; read by `GET /api/v1/servers/:id/roster` (`squad_crown`).

```json
{ "color": "grey",
  "squads": [{ "squad_name": "Alpha", "team_id": 1, "squad_id": 3, "created_at": "2026-09-27T21:04:00.000Z",
    "handoffs": [{ "to_name": "Ivan", "reason": "passed", "at": "2026-09-27T21:10:00.000Z" }],
    "disbanded_at": null, "abandoned_at": null }] }
```

`grey`: the creator handed command to a squadmate. `red`: the creator left the squad or disconnected while leading it, or it disbanded under them (red overrides grey). `created_at` is `null` for a squad that existed when tracking started.

## Redis stream: `events:server:{serverId}`

Entries have field `envelope` with a JSON `EventEnvelope`. Published by this worker:

- `rcon.connected` (AUTH succeeded) and `rcon.disconnected` (TCP drop or supervisor stop): empty payload.
- `rcon.players_polled`, after every successful full poll (every 30 s): `{ player_count, polled_at, latency_ms }`. It carries the count only, not the roster (see `rcon:roster:{id}`), to keep the 10000-entry stream small; readers also accept the legacy `players` array (`rconPlayersPolledPayload`).
- `squad.created` / `squad.leader_changed` / `squad.disbanded` (also inserted into `events`), `actor` = `{ kind: "player", id: "<eos>" }`. Payload `{ team_id, team_name, squad_id, squad_name, creator: { eos_id, steam_id64, name } }`; `leader_changed` adds `from`, `to` and `reason` (`passed` | `left_squad` | `disconnected`); `disbanded` adds `last_leader` (or `null`) and `creator_was_leader`.

## Heartbeat key: `worker:heartbeat:rcon`

Every 5 s, TTL 30 s, a `HeartbeatPayload` (`packages/shared-config/src/heartbeat.ts`). `status` is `"targets=N stalled=M"`: N supervised servers, M servers with a live RCON connection whose polling loop has been silent too long.

The beat is gated on progress (`createProgressGate`) and skipped when the 15 s reconcile pass has not completed for `tickStaleAfterMs(15 s)` (10 min 45 s), or when the worker holds RCON connections and every one of them has had no roster refresh, info refresh or full poll end for `tickStaleAfterMs(30 s)` (11 min 30 s; `RconSupervisor.isPolling`). A refresh that fails on RCON still ends, so it counts as progress; one stuck on the database does not. A server that is down, redialling or unreachable never silences the beat, and a single stuck server among healthy ones only raises `stalled`.

## Diagnostic events (`diag:queue`)

Emitted via `@squad/diag` (`createDiag({ redis, log })` built once at startup), fire-and-forget (failures swallowed), `component: 'worker-rcon'`; lifecycle kinds carry `serverId`.

| Kind | Severity | Trigger | Payload |
|---|---|---|---|
| `rcon.connected` | info | AUTH succeeded | `host`, `port` |
| `rcon.auth_failed` | error | `rcon auth rejected` (id=-1) or `rcon auth timeout` (5 s) | `host`, `port`, `err` |
| `rcon.disconnected` | warn | TCP close, 3-strike poll failure, or supervisor stop | `host`, `port`, `reason`, `connection_id` (the socket, also in the `connection_id` of its journal rows; absent when no client was created), `last_commands` (up to ten `{ at, verb, source, requestId, phase }` of the journalled commands and failed polls of that socket, oldest first; arguments never) |
| `rcon.reconnect_attempt` | warn | Before each backoff sleep; not emitted while the server is displaced (see `rcon.displaced`) | `host`, `port`, `backoffMs` |
| `rcon.displaced` | warn | The third authenticated connection in a row died before `stableConnectionMs`: another client probably holds a single-connection RCON host. A dial that fails outright (refused, timed out, auth rejected) breaks the run, so the three must be consecutive. Once per episode; redialling continues, and the per-cycle `rcon.reconnect_attempt` diag and `rcon client disconnected` warning stop (`rcon.disconnected` is still emitted every cycle). The episode ends the moment a connection has stayed up for `stableConnectionMs`, or when a dial fails | `host`, `port`, `youngConnections`, `stableConnectionMs` |
| `rcon.unjournaled_command` | warn | The reconciliation (every 60 s, for the game-side commands of the last pass, judged 2 minutes after they ran) found mutating `ADMIN COMMAND: ... from RCON` lines of the game with no journal `sent` row within 10 s: another client holds the RCON password, or a journal write failed open. One per server and pass; needs a log source for the server | `count`, `verbs` (first word of up to five summaries), `first_at`, `last_at` |
| `rcon.sessions_resumed` | info | The first roster after an RCON outage, a redial or a worker restart found open `player_sessions`: `resumed` stayed open, `closed` belonged to players who left in the meantime. Once per recovered outage. **Not emitted when no session was open** (a deploy over an empty server leaves no event), and an outage past the cap emits `rcon.sessions_closed` instead | `resumed`, `closed`, `outageMs` (time from the last reconciled roster, or from the start of the outage when none exists, to this roster), `origin` (`worker-start`: the first roster this process reconciled, i.e. a deploy or restart; `reconnect`: a redial inside the running process), `disconnectReason` (why the last connection of this process ended: `remote-close`, `explicit-close`, a dial or auth error; `null` when none ended yet) |
| `rcon.sessions_closed` | warn | Open `player_sessions` were closed: the outage outlasted the cap, or the target was removed | `closed`, `why`, `closed_at` |
| `rcon.command_not_sent` | warn | A queued command never reached the game: dropped as `stale` or `expired`, or the client was not connected | `request_id`, `command`, `reason` (`stale` \| `expired` \| `not_connected`) |
| `rcon.targets.changed` | info (no `serverId`) | Net delta of the polling set in `reconcile()` | `added`, `removed`, `total` (and `redialed`) |
| `rcon.roster_distrusted` | warn | `RosterParseGuard` refused a `ListPlayers` / `ListSquads` result; once a minute per distinct message | `problem` (`players` \| `squads`), `rows` + `parsed` + redacted `sample`, or `parsed` + `reported` |

Manual command timeouts surface through `rcon:command-result:{requestId}`; polling commands emit no per-command diag events.
