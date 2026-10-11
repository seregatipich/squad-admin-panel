# worker-log-ingest — Testing

## Running tests

```bash
pnpm --filter @squad/worker-log-ingest test
# or from the repo root:
pnpm turbo run test --filter=@squad/worker-log-ingest
```

## Test files

All tests live under `apps/workers/log-ingest/test/`.

### `patterns.test.ts`

Unit tests for the log line parser, event extractor, and Squad-fatal detector.

**Log line prefix parser:**

| Test | What it verifies |
|---|---|
| Parses `Display`-verbosity `LogGameMode` line | `category`, `verbosity`, `message` extracted correctly |
| Parses no-verbosity `LogGameState` line | `verbosity` is null |
| Filters audio-export noise | `isBenignNoise` returns true for known noise patterns on parsed lines |
| Noise markers in player text (#930) | a nickname or chat message containing a noise marker still yields `player.connected` / `onChat` |

**`LogIngestor` event extraction:**

| Test | What it verifies |
|---|---|
| `server.ready` only on configured beacon port | Wrong port → no event; correct port → `server.ready` |
| `match.started` only on `WaitingToStart → InProgress` | `EnteringMap → WaitingToStart` produces no event |
| `match.ended` only on `InProgress → WaitingPostMatch` | Correct state transition produces one event |
| `server.stopped` on exit code 143 (clean SIGTERM) | `ReturnCode=143` → `server.stopped` |
| `server.crashed` on non-143 non-zero exit | `ReturnCode=134` → `server.crashed` |
| Drops benign audio-export noise before parsing | Noise line → empty event list |

**Squad fatal/log-exit/assertion detection:**

| Test | What it verifies |
|---|---|
| Detects `LogExit:` lines | `detectSquadFatal` returns `{ ts, message, file: null, line: null }` |
| Detects `Fatal error:` lines | `detectSquadFatal` returns `{ ts, message, file: null, line: null }` |
| Detects `Assertion failed: … [File:… Line:…]` | `detectSquadFatal` returns `{ ts: null, message, file, line }` |
| `LogIngestor` invokes `onSquadFatal` once per matching line | Three fixture lines (one per pattern) → callback fired three times with parsed payloads + raw text |
| Ordinary log lines do not invoke `onSquadFatal` | Match-state-changed line → callback not fired |

### `ingest.test.ts`

Unit tests for the `LogIngestor` player connect/disconnect flow.

| Test | What it verifies |
|---|---|
| `player.connected` when EOS follows join in window | Correlation within 2500 ms window emits event with steam_id64 |
| No `player.connected` after correlation window expires | Late EOS line (> window ms) produces no event |
| `player.disconnected` with steam_id64 | Disconnect line extracts correct steam_id64 |
| `rcon.admin_command` on ADMIN COMMAND line | `LogSquad: ADMIN COMMAND: ListPlayers from RCON` |
| Empty list for unrecognised lines | Unknown category/message produces no events |

### `manager.test.ts`

Unit tests for `TailManager.reconcile` — the part of the worker that owns the aborters map and emits `tails.changed`.

| Test | What it verifies |
|---|---|
| Starts a tail per new server, emits `tails.changed` payload | Factory invoked once with `(serverId, beaconPort)`; diag emit carries `{ added: ['srv-a'], removed: [], total: 1 }`, `severity: 'info'`, `component: 'worker-log-ingest'` |
| Unchanged ticks do not emit | Two reconciles with the same wanted set → exactly one diag emit total |
| Removal emits `tails.changed` with `removed` populated | Drop a server from wanted → factory not re-invoked, abort closure fires once |
| Single tick can be both add and remove | Swap A for B in one reconcile → one diag emit with both lists populated |
| Optional diag is honoured | Manager constructed without diag does not throw on reconcile |
| `stopAll` aborts every running tail and clears the set | All abort closures invoked, `manager.size()` returns 0 |

### `retention.test.ts`

Unit tests for raw Squad log retention orchestration.

| Test | What it verifies |
|---|---|
| Calls the bridge sweep and emits counters | `squadLogRetentionSweep()` invoked once; pino log and `log.retention.sweep` diag carry deleted count/bytes, scan counters, retention days, and cutoff |
| Bridge failure does not crash worker | Rejected bridge call is logged, emits `log.retention.sweep_failed`, and resolves without throwing |
| Scheduler runs startup + hourly and stops | Immediate sweep on startup, repeat after `LOG_RETENTION_SWEEP_INTERVAL_MS`, no further calls after `stop()` |
| Scheduler does not overlap sweeps | An hourly tick that fires while the previous sweep is still pending is skipped; the next tick after completion runs normally |

### `alerts-store.test.ts` / `alerts-wiring.test.ts`

Alert-rule runtime against the real test database and Redis ([#19](https://github.com/seregatipich/squad-admin-panel/issues/19)): an enabled rule writes `alert_events` and a disabled one does not, replayed events raise nothing twice, the connect window and cooldown of `unusual_activity`, `admin_login_new_ip` for admins vs. players, `custom` thresholds, invalid stored configs, and the IP-free live-bus frame. `alerts-wiring.test.ts` pins that `src/index.ts` calls the runtime for every parsed event, before the identity handler records a connect's IP. The engine's pure verdicts stay in `alerts-engine.test.ts`.

### `contract.test.ts`

Subprocess contract tests (Redis DB 14, spawns `dist/index.js`).

| Test | What it verifies |
|---|---|
| Publishes heartbeat within 30s of start | `worker:heartbeat:log-ingest` key has TTL ≤ 30s |
| Exits 0 on SIGTERM within 5s | Graceful shutdown path |

## Stream readers and RCON chat (#27, #2)

| File | What it verifies |
|---|---|
| `alerts-stream.test.ts` | real Postgres + Redis: a `custom` rule on `rcon.disconnected` published as a worker-rcon envelope raises one `alert_events` row, a replay raises none, log-derived kinds are left to the log tail, malformed entries do not stop the reader |
| `rcon-chat.test.ts` | real Postgres + Redis: a chat entry on `rcon:chat:{id}` produces the `AdminWarn` answer to `!rules` / `!stats`, a `chat_keyword` automation run, one `!report` record; a line the log tail already handled is not handled again; malformed entries are dropped |
| `combat-batch.integration.test.ts` | real Postgres: a 100-line batch records the same `events`, `combat_events` and dossier rows as the lines one at a time; replays and in-batch duplicates count once; one bad line does not cost its batch; a failed live publish does not undo the events; statements and Redis commands per damage line before and after batching |
| `combat-batcher.test.ts`, `combat-lookups.test.ts` | `CombatBatcher` flush on size and on time, serial in-order writes, drop bound and the drop summary; roster, player-id and open-match caches (ttl, invalidation, no caching of a failed or ended-match read) |
| `stream-consumer.test.ts` | group start positions, retry of a failed entry through the reclaim sweep, per-entry dedup, recovery from a deleted stream |
| `chat-dedupe.test.ts`, `report-parser.test.ts` | the claim keys of both producers, `parseReportFromChat` |
| `alerts-wiring.test.ts` | `index.ts` starts both readers on connections of their own and claims every chat line and report |

### Idempotency, replay and shutdown (no database needed unless noted)

| File | What it verifies |
|---|---|
| `connect-enforcement.test.ts` | the moderation handlers run for a new `player.connected` / `player.name_changed` and not for a replayed one; a failed `events` insert counts as new |
| `alerts-retry.test.ts` | an alert write failure leaves the event retryable (no dedup key, rule cooldown released); a replay after success is a duplicate; overlapping evaluations raise once; a retry stores only the alerts that were not stored yet (no second row for an earlier rule); a failing live-bus publish neither fails the event nor lets the retry insert again |
| `player-identity.test.ts`, `player-identity-db.test.ts` (database) | a connect not newer than `last_seen_at` only back-fills missing identifiers: no `last_seen_at`, name, steam id, conflict or history change, the IP count stays put; the first processing of each line applies in order |
| `stream-consumer.test.ts` (Redis) | the consumer reports an iteration per loop pass, also on an empty stream and after a failing handler, and stops reporting while a handler never settles (the heartbeat gate's input) |
| `index.test.ts` | the heartbeat is gated: it stops once no loop has made progress |
| `alt-ban-cooldown.test.ts` | the evasion cooldown is released when the signal could not be raised |
| `publish.test.ts` | the dedup key is set after the `XADD`, a failed `XADD` leaves none |
| `stream-consumer-groups.test.ts` | group start position: `$` only for streams present at the first successful discovery |
| `work-tracker.test.ts` | shutdown drain of tracked work with a timeout; `singleFlight` skips overlapping runs |
| `report-store-atomic.test.ts` | a new report row and its event commit together (fake database with rollback) |
| `vip-expiry-warn-claim.test.ts` | the pending rows are claimed before the warning and given back if it cannot be queued; `vip-expiry-warn.test.ts` (database) races two connects |
| `match-store.test.ts` (database) | opening a match closes the server's older open matches; a replayed older `open` leaves the live one alone |

## Test data

Samples are hardcoded Squad log lines matching actual v10.3.1 output. No external fixtures needed.
