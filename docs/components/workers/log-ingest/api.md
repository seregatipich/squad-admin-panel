# worker-log-ingest — API surface

No HTTP surface. All output is Redis Streams, pub/sub and diag events.

## Redis stream: `events:server:{serverId}`

Field `envelope` holds a JSON `EventEnvelope`; published with MAXLEN ~10 000.

```json
{
  "event_id": "<uuidv7>", "version": 1, "type": "<event type>", "server_id": "<uuid>",
  "ts": "<ISO-8601 from Squad log line>",
  "actor": { "kind": "system", "id": null }, "correlation_id": null, "payload": { }
}
```

| Type | Trigger | Payload |
|---|---|---|
| `server.ready` | `LogNet: Created socket for bind address: 0.0.0.0:{beaconPort}`, only when the same ingestor saw a `RequestExit` line before it (Squad writes the bind line at every map load too, #270); a start whose exit line this ingestor never saw (a re-attached container tail) emits none, `rcon.connected` still marks it | `{ port }` |
| `server.stopped` | `LogCore: RequestExit(... ReturnCode=<n>)` with `n` in `ORDERLY_EXIT_CODES`: 0, or 128 plus the signal: 129 (SIGHUP, the nightly restart), 130 (SIGINT), 143 (SIGTERM) | `{ exit_code }` |
| `server.crashed` | `LogCore: RequestExit(... ReturnCode=<n>)` with any `n` outside `ORDERLY_EXIT_CODES` (for example 134, 137, 139) | `{ exit_code }` |
| `player.connected` | `LogNet: Join succeeded: <name>` paired with the `LogSquad: PostLogin … (IP: <ip> \| Online IDs: EOS: <eos> steam: <steam>)` line of the same log chain id within 2500 ms ([flows.md](./flows.md#player-connect-correlation)); a `PostLogin` without a `steam:` id emits nothing | `{ name, eos_id, steam_id64, ip }` |
| `player.disconnected` | `LogNet: UChannel::Close … PC: <PlayerController>_C_<n>, … UniqueId: RedpointEOS:<eos>`; the line carries no Steam id | `{ eos_id, steam_id64: null, reason: null }` |
| `rcon.admin_command` | `LogSquad: ADMIN COMMAND: <summary> from <source>`, every admin command, including a ban | `{ summary, source }` |
| `ban.observed` | `LogSquad: ADMIN COMMAND: <admin> Banned player <n>. [Online IDs= EOS: <eos> steam: <steam>] <name> for interval <length> from <source>`, emitted next to the `rcon.admin_command` of the same line ([flows.md](./flows.md#ban-observations-196)) | `{ steam_id64, eos_id, name, admin_label, source, interval, expires_at }` |
| `ban.join_refused` | `LogGameMode: Unable to PreLogin Player <eos> due to Unable to join, banned from server.`; the refused player never reaches `player.connected` | `{ eos_id }` |
| `match.started` | `Match State Changed from WaitingToStart to InProgress` (once, although logged under two categories) | `{ from_state, to_state }` |
| `match.ended` | `Match State Changed from InProgress to WaitingPostMatch` (once, although logged under two categories) | `{ from_state, to_state }` |

Dedup key `dedup:log-ingest:v1:{event_id}` is checked (`EXISTS`) before each `XADD` and set (`SET … EX 86400`) after it succeeded; an existing key drops the event. A failed `XADD` leaves no key so a replay publishes again; a failed key write can publish twice, which consumers' own dedup absorbs.

## Alert rules (`alert_events`)

`src/alerts/store.ts` runs the engine (`src/alerts/engine.ts`) for every event the parser emits. Enabled rules are cached for 15 s; a row whose `config` fails its type's schema is skipped with `alert rule skipped: invalid config`. `POST`/`PUT /api/v1/alert-rules` reject such configs (400): positive `connectThreshold`, `windowMinutes` in (0, 1440], non-empty `eventKind`, non-negative `threshold`.

| Rule type | Fires on | Policy |
|---|---|---|
| `server_crashed` | `server.crashed` | every crash; default severity `critical` |
| `unusual_activity` | `player.connected` when connects in the last `windowMinutes` (default 5) reach `connectThreshold` | at most once per window per server |
| `admin_login_new_ip` | `player.connected` of a player with an unexpired `panel_access` role (or Owner) from an IP missing in `player_ip_history` | evaluated before the identity handler records the IP |
| `custom` | event type equals `eventKind` | every match, or once per `threshold` matches (counter restarts after firing) |

`custom` rules see two sets of kinds. Those this parser emits (`server.ready|stopped|crashed`, `player.connected|disconnected`, `match.started|ended`) are evaluated inline. Those worker-rcon publishes (`rcon.connected`, `rcon.disconnected`, `rcon.players_polled`, `performance.degraded`, `squad.created`, `squad.leader_changed`, `squad.disbanded`) are evaluated by a stream reader (`src/alerts/stream.ts`, group `log-ingest-alert-stream:v1`) on its own connection over `events:global` and every live `events:server:{id}` (not `:shadow` copies), skipping other kinds (`STREAM_ALERT_KINDS`). Kinds raised by other producers (`bansync.failed`, `externalban.matched`, `alt.ban_evasion_suspected`, `remotelist.stale_fetch` (worker-scheduler), `server.seeding_*`) are not evaluated here to avoid double alerts; a rule on any other kind is accepted and never fires.

Each firing goes through `src/alerts/sink.ts` (no transport configured in any deployment, `delivered` stays `false`), is inserted into `alert_events` and announced as an `alert.triggered` live-bus frame (best-effort) with `data` `{ event_kind: <rule type>, rule_id, rule_name, severity, server_id }`, never the payload (it holds an IP for `admin_login_new_ip`). `GET /api/v1/alerts` strips `payload.ip` without `player:view_ips`.

| Key | Type | Purpose |
|---|---|---|
| `dedup:log-ingest-alerts:v1:{event_id}` | string, `EX 86400`, set after alerts were stored | one evaluation per event; a failed evaluation leaves no key and is retried |
| `dedup:log-ingest-alerts:v1:{event_id}:{rule_id}` | string, `EX 86400`, set right after the insert | one stored alert per event and rule, so a retry skips already stored alerts |
| `alerts:connects:{serverId}` | sorted set (score = event time, member = event id) | sliding connect window for `unusual_activity` |
| `alerts:cooldown:{ruleId}:{serverId}` | string, `PX <window> NX` | once-per-window guard (released if the alert could not be stored) |
| `alerts:custom-count:{ruleId}:{serverId}` | counter | matches since the last firing of a threshold `custom` rule |

## Chat reactions from RCON (`rcon:chat:{serverId}`)

Squad does not log in-game chat; worker-rcon receives it over RCON and XADDs each parsed line to `rcon:chat:{serverId}` (`MAXLEN ~ 2000`, field `entry`, JSON `{ v: 1, ts, channel, eos_id, steam_id64, player_name, message }`, schema `rconChatEntrySchema` in `@squad/shared-types`). `src/chat/rcon-chat.ts` reads these with group `log-ingest-rcon-chat:v1` and runs the `chat_keyword` automations. This feed is the only chat input of the worker; the log tail parses no chat.

A redelivered stream entry is handled once: `chat:handled:{serverId}:{sender}:{channel}:{sha1(text)}` is claimed with `SET NX EX 15`. A malformed entry is logged and dropped; a handler failure is logged and acked (the rule's cooldown is already claimed); only a Redis failure leaves the entry pending for the reclaim sweep (30 s idle). Both stream readers (`runStreamConsumer` in `@squad/worker-kit`) use their own Redis connection because `XREADGROUP` blocks.

## Heartbeat key: `worker:heartbeat:log-ingest`

Every 5 s, TTL 30 s; `status` is `"tails=N"` (active tails). The beat is gated on loop progress (`createProgressGate`, `packages/shared-config/src/heartbeat.ts`): it is skipped while the reconcile pass or either stream consumer has not completed an iteration for `tickStaleAfterMs(interval)` (`interval x 3 + 10 min`: 10 min 45 s for reconcile, 10 min 3 s for consumers). The key then ages out, `GET /api/v1/health/workers` reports the worker behind, then lost, and `worker.heartbeat_lost` fires. An empty stream counts as progress; a consumer stuck in a handler, DB call or Redis call does not. A tail with no lines does not count against the beat.

## Diagnostic events (`diag:queue`)

Emitted through `@squad/diag` (`createDiag({ redis, log })`), fire-and-forget (failures swallowed). All carry `component: 'worker-log-ingest'`; per-server kinds carry `serverId`.

| Kind | Severity | Trigger | Payload |
|---|---|---|---|
| `tail.started` | info | tail begins, just before `containerLogsFollow` | `container: 'squad-{uuid}'` |
| `tail.stopped` | info | stream returned, threw, or was aborted; or the bridge refused a dial with `since` (the redial without it follows) | `container`, `reason: 'aborted' \| 'stream-end' \| 'stream-error' \| 'since_refused'`, `error?`, `code?` (only with `since_refused`) |
| `log_ingest.gap` | warn | a container tail resumed with `since` and its first timestamped line is later than the cursor, so lines in between were lost (once per dial; not when an older line came first: a line of the context window, or a line older than the context window, which means the bridge ignored `since`); or an SSH tail reattached and its first Squad-timestamped line is later than the last line it delivered before the drop (once per reattach) | container: `container`, `cursor`, `first_line_at` (Docker nanosecond timestamps); SSH: `source: 'ssh'`, `host`, `port`, `last_line_at`, `first_line_at` (Squad timestamps `YYYY.MM.DD-HH.MM.SS:mmm`) |
| `tails.changed` | info (no `serverId`) | `TailManager.reconcile()` net delta is non-zero | `added: string[]`, `removed: string[]`, `total` |
| `parser_error` | warn | a `[`-prefixed line did not match `PREFIX`, or `handleMessage` threw | `lineSample` (<=200), `regex` (`'PREFIX'` or failing category), `errorMessage` |
| `parser.line_family` | info, warn when fewer than half the lines were read | a window of a watched family on one server, each judged on its own: `vehicle_seat_enter` / `vehicle_seat_exit` (`Entered Vehicle` / `Exited Vehicle`, 25 lines each, read only with the `Asset Name` and the `Seat Number`), `possess` (other `OnPossess()` / `OnUnPossess()`, 500), `vehicle_health` (health lines of vehicles nobody sits in, and unreadable ones, 500) or `vehicle_crewed_hit` (hits on crewed vehicles: the health line, read when the `TakeDamage` line gave the vehicle actor, and the `TakeDamage` line, read when a readable health line follows within a second, 50). A window with an unread line always; the first fully read one after it at once (`payload.recovered`, message `(recovered)`); any other fully read one at most once an hour per family. What it can and cannot detect: [flows.md](flows.md#vehicle-of-a-possessed-player-181) | `family`, `seen`, `matched`, `recovered` (only on a recovery) |
| `squad.log.fatal` | fatal | a line matched `Fatal error:` or `Assertion failed: …`; no de-duplication. `LogExit:` lines are not fatal: Unreal writes them at every orderly shutdown (#269) | `ts`, `file`, `line`, `raw` (<=500); `message` is the parsed `msg` sliced to <=200 |

The regexes are `SQUAD_FATAL_ERROR`, `SQUAD_ASSERTION_FAILED` in `parser/patterns.ts`; `detectSquadFatal(line)` returns `{ ts, message, file, line } | null` and runs before the prefix parser (after the noise filter). `file`/`line` are set only for assertions.
