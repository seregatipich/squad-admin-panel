# worker-rcon — API surface

The worker has no HTTP surface. Its public contracts are Redis keys and stream entries.

## Redis key: `rcon:status:{serverId}`

Written by `StatusPublisher.writeStatus()` after every state transition and every successful poll.

**TTL:** 300 s. Absence means the server is not being polled (stopped or worker crashed).

**Value shape:**

```json
{
  "state": "connected" | "connecting" | "disconnected",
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

Fields `player_count`, `last_poll_at`, `tickrate_rt`, `current_map`, `next_level`, `next_layer`, `game_mode`, `squad_count`, `licensed_server`, `password_protected` and `roster_parse_error` are present only when `state = "connected"`.

`licensed_server` / `password_protected` come from `LICENSEDSERVER_b` / `Password_b` of `ShowServerInfo` and are omitted while the reply lacks them. Squad 10.x lists servers through EOS sessions (`SESSIONTEMPLATENAME_s: GameSession`, `LicenseId_s`) and its game process never logs on to Steam, so it does not answer A2S on the query port ([#127](https://github.com/seregatipich/squad-admin-panel/issues/127)); a licensed server is what the in-game browser lists, and the server page uses these flags instead of the A2S answer for the "Порт запросов" row.

`roster_parse_error` is `null` normally. It is `["players"]`, `["squads"]` or both when the `ListPlayers` / `ListSquads` reply listed rows the parser did not read — none of them ([#126](https://github.com/seregatipich/squad-admin-panel/issues/126): the reply format changed) or only some (a partly matching format, a damaged row) — or, for `players`, when the list is shorter than the player count `ShowServerInfo` reported (by more than `max(3, 10 %)` of it; the count comes from the latest info refresh and is ignored once it is 15 s old). A roster that is cut short is therefore never applied as a smaller server. The matching `player_count` / `squad_count` are then `null` (unknown, not 0), `rcon:roster` / `rcon:squads` keep their last good value, and the poll skips everything derived from the unreadable list (player upserts, kit time, sessions, `rcon.players_polled`, seeding, squad history). The worker logs a warning with a redacted sample — field names and numbers only, never ids or names — and emits a `rcon.roster_distrusted` diag event (`warn`, payload `problem`, `rows`/`parsed` or `parsed`/`reported`, and the sample), each at most once a minute per distinct problem message. A `ShowServerInfo` reply that yields no map name and a `ShowNextMap` reply in an unknown format are logged the same way (the Squad v10.6.0 sentence `Next map is not defined` is a normal "no next layer" reply and parses to null level and layer, [#146](https://github.com/seregatipich/squad-admin-panel/issues/146)) (`problem: server_info` with the reply's field names, `problem: next_map`).
Fields `backoffMs` and `reason` are present only when `state = "connecting"`.

The API returns `{ state: "not_polled" }` when the key is absent. The UI renders `"— (сервер не запущен)"` ("— (server is not running)").

## Redis key: `a2s:status:{serverId}`

The best-effort A2S_INFO query of the server's query port, written by the full poll (every 30 s), TTL 90 s.

```json
{ "visible": true, "server_name": "...", "map": "...", "players": 42, "max_players": 100,
  "latency_ms": 31, "queried_at": "<ISO-8601>", "last_success_at": "<ISO-8601>" }
```

after three consecutive probes without an answer:

```json
{ "visible": null, "reason": "timeout", "queried_at": "<ISO-8601>", "last_success_at": "<ISO-8601> | null" }
```

`visible` is what the server reported (`false` = it answered and says it is not listed); `null` means the query got no answer and says nothing about visibility ([#127](https://github.com/seregatipich/squad-admin-panel/issues/127)). `reason` is `timeout`, `dns_error`, `refused_address`, `socket_error` or `bad_response`. `last_success_at` survives a worker restart while the previous entry is still cached. Workers before this change wrote `visible: false, reason: "timeout"` for a timeout; `GET /api/v1/servers` and `/servers/{id}` normalise that to `visible: null`. For an external server the host is resolved with `dns.lookup({ all: true })` right before the query and refused (`refused_address`) when any answer is loopback, link-local, unspecified or a private range outside `EXTERNAL_HOST_PRIVATE_ALLOWLIST`; the query goes to the address that was checked, never to the hostname again ([#96](https://github.com/seregatipich/squad-admin-panel/issues/96)).

## Redis stream: `rcon:chat:{serverId}`

Every parsed in-game chat line, for `worker-log-ingest` ([#2](https://github.com/seregatipich/squad-admin-panel/issues/2)): `XADD rcon:chat:{id} MAXLEN ~ 2000 * entry <json>` with `{ v: 1, ts, channel, eos_id, steam_id64, player_name, message }`. Best-effort and independent of the `chat_messages` archive write.

## Redis key: `rcon:squads:{serverId}`

Written after every successful poll.

**TTL:** 90 s.

**Value shape:**

```json
{
  "server_id": "<uuid>",
  "polled_at": "<ISO-8601>",
  "squads": [
    {
      "team_id": 1,
      "team_name": "United States Army",
      "squad_id": 2,
      "name": "INF",
      "size": 9,
      "locked": false,
      "creator_name": "Alpha",
      "creator_eos_id": "abcdef0123456789abcdef0123456789",
      "creator_steam_id64": "76561198012345678",
      "is_command_squad": false
    }
  ]
}
```

## Redis stream: `rcon:commands:{serverId}`

Consumed by `RconCommandQueue` only while the per-server supervisor has an authenticated RCON session. The API writes P0 operator commands here first and uses direct TCP RCON only when the worker is not connected or the stream write fails before the command is accepted.

**Consumer group:** `worker-rcon:commands:v1`.

**Entry shape:** field `request` with JSON:

```json
{
  "request_id": "<uuid-or-request-id>",
  "command": "AdminBroadcast" | "AdminEndMatch" | "AdminReloadServerConfig",
  "args": ["Server is shutting down in 15 seconds"],
  "actor_player_id": "76561198012345678",
  "enqueued_at": "<ISO-8601>"
}
```

Validation is intentionally narrow:

- `AdminBroadcast` requires exactly one non-empty message argument, max 300 chars, with no CR/LF/NUL control characters.
- `AdminEndMatch` accepts no args.
- `AdminReloadServerConfig` accepts no args.
- Other RCON commands are rejected and acknowledged with an error result.

## Redis key: `rcon:command-result:{requestId}`

Written by `RconCommandQueue` after a queued operator command finishes or is rejected.

**TTL:** 120 s.

**Value shape:**

```json
{
  "ok": true,
  "server_id": "<uuid>",
  "request_id": "<uuid-or-request-id>",
  "command": "AdminBroadcast",
  "response": "Broadcast sent",
  "completed_at": "<ISO-8601>",
  "duration_ms": 42
}
```

Failed results use `ok: false` and `error` instead of `response`.

Pending entries are reclaimed with `XAUTOCLAIM` after 60 s idle. Before replaying a claimed entry, the worker checks this result key; if it already exists, the worker only acknowledges the stream entry.

## Redis hash: `rcon:squad-crowns:{serverId}`

One field per squad creator (EOS id) who gave up command of a squad they created in the current match. Written by `trackSquads` whenever that creator's history changes. The TTL (`SQUAD_CROWNS_TTL_SECONDS`, 6 h) is refreshed on every write, and the hash is deleted on a match reset. Contract: `packages/shared-types/src/squad-crowns.ts` (`squadCrownSchema`). Read by `GET /api/v1/servers/:id/roster` (`squad_crown`).

```json
{
  "color": "grey",
  "squads": [
    {
      "squad_name": "Alpha",
      "team_id": 1,
      "squad_id": 3,
      "created_at": "2026-09-27T21:04:00.000Z",
      "handoffs": [{ "to_name": "Ivan", "reason": "passed", "at": "2026-09-27T21:10:00.000Z" }],
      "disbanded_at": null,
      "abandoned_at": null
    }
  ]
}
```

`grey`: the creator handed command to a squadmate. `red`: the creator left the squad or disconnected while leading it, or it disbanded under them (red overrides grey). `created_at` is `null` for a squad that already existed when tracking started. `abandoned_at` is when the creator gave up command by leaving.

## Redis stream: `events:server:{serverId}`

The event types below are published by this worker. All entries use field name `envelope` containing JSON-encoded `EventEnvelope`.

### `rcon.connected`

Emitted when AUTH succeeds.

```json
{ "payload": {} }
```

### `rcon.disconnected`

Emitted when the TCP connection drops or the supervisor stops.

```json
{ "payload": {} }
```

### `rcon.players_polled`

Emitted after every successful full poll cycle (every `RCON_POLL_INTERVAL_MS`, 30 s by default). It carries the player count only: the roster itself is in `rcon:roster:{id}`, and the full list (~16-20 KB at 80 players) used to make the 10000-entry `events:server:{id}` stream hold ~170 MB per busy server. Entries written before this change still carry a `players` array instead of `player_count`; readers accept both (`rconPlayersPolledPayload`).

```json
{
  "payload": {
    "player_count": 80,
    "polled_at": "<ISO-8601>",
    "latency_ms": 45
  }
}
```

### `squad.created` / `squad.leader_changed` / `squad.disbanded`

Emitted by squad history (see `flows.md`) and also inserted into `events`. `actor` is `{ "kind": "player", "id": "<eos>" }`.

```json
{ "payload": { "team_id": 1, "team_name": "United States Army", "squad_id": 3, "squad_name": "Alpha",
  "creator": { "eos_id": "<eos>", "steam_id64": "76561198012345678", "name": "Anna" } } }
```

`squad.leader_changed` adds `from`, `to` (same shape as `creator`) and `reason` (`passed` | `left_squad` | `disconnected`). `squad.disbanded` adds `last_leader` (or `null`) and `creator_was_leader`.

## Heartbeat key: `worker:heartbeat:rcon`

Published every 5 s, TTL 30 s. Value is a `HeartbeatPayload` JSON object (see `packages/shared-config/src/heartbeat.ts`). The `status` field contains `"targets=N stalled=M"`: N is the number of supervised servers and M the number of servers with a live RCON connection whose polling loop has been silent for too long.

The beat is gated on progress (`createProgressGate`, `packages/shared-config/src/heartbeat.ts`) and is skipped when the 15 s target reconcile pass has not completed for `tickStaleAfterMs(15 s)` (10 min 45 s), or when the worker holds RCON connections and every one of them has had no roster refresh, info refresh or full poll run to its end for `tickStaleAfterMs(30 s)` (11 min 30 s; `RconSupervisor.isPolling`). A refresh that fails on RCON still ends, so it counts as progress; one stuck waiting on the database does not. A server that is down, redialling or unreachable has no loop to be stuck and never silences the beat, and a single stuck server among healthy ones only raises `stalled`.

## Diagnostic events (`diag:queue` Redis Stream)

The worker emits structured `DiagEvent`s via `@squad/diag` (`createDiag({ redis, log })` constructed once at startup, passed into the supervisor). Every emit is fire-and-forget — failures are swallowed so telemetry never derails the supervisor. All six kinds carry `component: 'worker-rcon'`. Lifecycle kinds carry `serverId` so the bundle's per-server brief can group them.

| Kind | Severity | `serverId` | Trigger | Payload fields |
|---|---|---|---|---|
| `rcon.connected` | `info` | yes | AUTH succeeded against the target | `host`, `port` |
| `rcon.auth_failed` | `error` | yes | `RconClient.authenticate()` raised `rcon auth rejected` (id=-1) or `rcon auth timeout` (5 s) | `host`, `port`, `err` |
| `rcon.disconnected` | `warn` | yes | TCP close (remote-close / explicit-close), 3-strike poll-failure circuit-breaker, or supervisor stop | `host`, `port`, `reason` |
| `rcon.reconnect_attempt` | `warn` | yes | Before each backoff sleep that precedes a reconnect | `host`, `port`, `backoffMs` |
| `rcon.targets.changed` | `info` | no | Net delta in the polling set during `RconSupervisor.reconcile()` (no emit when the set is unchanged) | `added: string[]`, `removed: string[]`, `total: number` |
| `rcon.roster_distrusted` | `warn` | yes | `RosterParseGuard` refused to apply a `ListPlayers` / `ListSquads` result: rows the parser dropped, or a player list short of the reported count. At most once a minute per distinct message | `problem` (`players` \| `squads`), `rows` + `parsed` + redacted `sample`, or `parsed` + `reported` |

Manual command timeouts are surfaced to the API through `rcon:command-result:{requestId}`. Polling commands (`ListPlayers`, `ListSquads`, `ShowServerInfo`, `ShowNextMap`) still avoid noisy per-command diag emits.

The `events:server:{serverId}` stream still carries the existing `rcon.connected` / `rcon.disconnected` envelope events for the live-bus fan-out — those are unchanged and orthogonal to the new `diag:queue` emits documented above.
