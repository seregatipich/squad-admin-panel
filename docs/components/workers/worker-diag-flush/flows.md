# worker-diag-flush — Flows

## Startup

1. Read `DATABASE_URL` and `REDIS_URL` (fatal exit on miss); create the pg pool (`max: 2`) and the Redis client (`maxRetriesPerRequest: null`, `enableReadyCheck: false`, both needed for blocking reads). Redis `error`/`reconnecting` are logged at `warn`/`info` only, since ioredis retries.
2. `XGROUP CREATE diag:queue diag-flush $ MKSTREAM`; `BUSYGROUP` is swallowed, any other error crashes.
3. Start the heartbeat (`worker:heartbeat:diag-flush`), emit `diag_flush.started`, start the journald forwarder unless disabled, call `markReady()`, log `worker-diag-flush ready`, enter the loop.

## Main loop

Each iteration: run the reclaim sweep if due (below), then
`XREADGROUP GROUP diag-flush diag-flush-${pid} COUNT $BATCH_SIZE BLOCK 1000 STREAMS diag:queue >` (`>` = entries never delivered to the group). A `null` reply (timeout) loops. Otherwise `flushBatch`:

1. `parseEntry` each entry; every stream id goes to `ackIds`, valid rows to the batch. An entry Postgres could never store yields `null`: a missing required field, an `id`/`server_id`/`actor_player_id` that is not a UUID, an unparseable `ts`, a severity outside the CHECK list, or a non-JSON `payload`. It is logged at `warn` (`malformed diag entry; ACKing without insert`) with `streamId` and raw fields and dropped for good (no dead-letter queue; grep the logs for `malformed diag entry|rejected by Postgres` to inventory drops).
2. If any row is valid, one multi-row INSERT with `ON CONFLICT (id, ts) DO NOTHING`.
3. `XACK` all ids, then `XDEL` them: the stream is a transient queue (Postgres holds the history), and `XDEL` runs strictly after `XACK`, which runs after the INSERT commits, so an unflushed entry is never removed.

An all-malformed batch skips the INSERT but is still acked.

## Failure handling

- **Postgres rejects a row** (SQLSTATE class 22 or 23, e.g. a `ts` with no partition after a long outage, or a deleted `server_id`): `flushBatch` retries the rows one by one, logs and drops the rejected ones (`diag entry rejected by Postgres; ACKing without insert`), inserts the rest, and acks the whole batch.
- **Postgres or Redis unavailable** (anything not a row rejection): the exception leaves `flushBatch`, the loop logs `flush iteration failed` and sleeps 1 s. Nothing is acked, and the reclaim sweep re-flushes the batch; `ON CONFLICT` makes a partial earlier insert harmless.
- **Reclaim sweep**: at startup and every 30 s, `reclaimPendingEntries` runs `XAUTOCLAIM diag:queue diag-flush <consumer> 60000` until the cursor returns to `0-0` and flushes the claimed entries like a fresh batch. It covers failed flushes and entries read by a dead consumer (a restart changes the consumer name), including the last read before a shutdown. A page whose flush fails stays pending and the sweep carries on with the pages behind it, then reports the first failure.
- **`NOGROUP`** (the stream was deleted, taking its group along): the loop logs `flush iteration failed`, re-creates the group with `XGROUP CREATE ... MKSTREAM` and resumes; without that every read would reject until a restart.

## Journald forwarder

`startJournaldForwarder({ redis, log })` runs alongside the loop. The Go bridge writes `DIAG_EVENT` JSON lines to stderr via `handlers.DiagLog` ([bridge api](../../bridge/api.md#diagnostic-events-journald)); systemd captures them, and the worker's `journalctl -u panel-host-bridge -o json -f --since "30s ago"` child feeds each line to `parseJournaldLine` (unwrap `MESSAGE`, require `DIAG_EVENT === '1'`) then `handleJournaldLine` (`XADD diag:queue MAXLEN ~ 100000`), into the same stream the main loop drains.

Failure modes:

- `journalctl` missing: `journalctl spawn failed` is logged once; the forwarder is dead but the consumer loop and heartbeat keep running.
- A line that is not our `DIAG_EVENT` shape is skipped silently (the common case).
- `XADD` rejects: `diag journald-forward failed` at `warn`; the next line continues, no replay.
- Subprocess exit: logged at `info`; there is no auto-restart inside the worker, but the heartbeat `status` becomes `degraded (journald forwarder down)` (otherwise `ok`).

## Heartbeat

`startHeartbeat` publishes every 5 s, gated on loop progress: a loop wedged inside an iteration stops the beats, so the key expires and `worker.heartbeat_lost` fires.

## Shutdown (SIGINT / SIGTERM)

Via `createGracefulShutdownController`: set `stopped`, emit `diag_flush.stopped` (bounded wait, since with Redis down the queued XADD never settles), stop the heartbeat, `journald.stop()` then `await journald.drain()` (child exited and every in-flight `handleJournaldLine` settled, so no late `xadd` races `redis.quit()`), await the in-flight batch (INSERT and XACK complete before the clients close), `sql.end({ timeout: 5 })`, `redis.quit()`, exit 0. A loop sitting in a `BLOCK` read is aborted by the quit; the loop logs once and exits.
