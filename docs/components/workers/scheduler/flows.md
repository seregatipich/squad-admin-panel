# worker-scheduler — Flows

1. Connect to Postgres, Redis, and the host bridge, then publish the scheduler
   heartbeat.
2. On each tick, run the seed schedule, one-off rotation schedule, weekly
   profile, scheduled task, map vote and season finalize ticks concurrently.
   Each has a 10 minute deadline (`SUB_TICK_TIMEOUT_MS`): a tick that outruns it is
   logged as failed (`tick timed out after 600000 ms`) and the pass stops waiting for
   it, so the other ticks and the heartbeat progress are not held. It cannot be
   cancelled, so it is not started again (the pass logs `scheduler tick skipped`)
   until the earlier run settles; two overlapping runs would dispatch the same due
   work twice. The Redis client has a 5 s `commandTimeout`.
   The seed schedule, rotation schedule, scheduled task, map vote and season
   finalize ticks emit their `*.run_ok` diag event only when the pass executed,
   applied, skipped, finalized or failed something, so an idle 30 s pass writes no
   event; failures (`*.run_failed`, `*.entry_failed`) are always emitted.
3. Due one-off rotations are skipped while `depot:updating` is set (the skip
   is audited once per occurrence); otherwise the selected RCON command is
   queued and the execution cursor/audit row is written. Every scheduled RCON
   command (rotation, seed, scheduled task) carries a request id derived from
   the entry and occurrence (`rotation-schedule:<id>:<occurrence>`,
   `seed-schedule:<id>:<occurrence>:layer|broadcast`,
   `scheduled-task:<id>:<occurrence>`), so when the cursor write fails after the
   enqueue, the next tick's re-send is dropped by worker-rcon's done marker
   instead of changing the layer twice. One failing entry is reported as
   `rotation_schedule.entry_failed` / `seed_schedule.entry_failed` and never
   stops the entries after it. A `restart` task goes through the host bridge,
   which does not dedupe, so `restartServer` claims the occurrence first with
   `SET scheduler:restart-claim:<scheduled-task request id> 1 EX 86400 NX`
   (after the external/deleted-server checks): a failed cursor write after a
   restart finds the claim on the next tick and does not restart the server
   again. A restart that throws releases the claim so the retry can run; a
   worker crash in the middle of a restart keeps it (the occurrence is never
   restarted twice).
   The scheduled SEED-4 seed call ("need seeders" notification before an
   occurrence) is claimed per entry and occurrence with
   `SET seed:call:scheduled:<entry id>:<occurrence ISO> ... EX 7200 NX`, so every
   occurrence of a recurring entry notifies exactly once however many ticks fall
   inside its lead-time window. It deliberately does not use the per-server
   `seed:call:cooldown:<serverId>` key of the API's manual
   `POST /servers/:id/seed-call`: a scheduled call neither blocks a manual one
   nor is blocked by it. The claim is released when nothing was published yet.
4. At the configured server-local hour, choose the weekday profile or default,
   replace only the ROT-2 managed segment, and write the application cursor and
   audit row. The read-modify-write of `LayerRotation.cfg` runs under the same
   per-file advisory lock (`config-write:<serverId>:LayerRotation.cfg`) the
   API's config editor writes under, so neither overwrites the other; the key
   and the lock helper (`withConfigFileLock`) live once in `@squad/db`. A file
   that changes also gets a `config_versions` row (author label
   `rotation-scheduler`, written before the disk write in the same transaction),
   like every other panel write; a file that already holds the profile gets
   neither a row nor a write.
5. AUTO-2 scheduled tasks: for each due row, dispatch the action (restart via the
   SRV-3 container boundary, or an `AdminSetNextLayer`/`AdminChangeLayer`/
   `AdminBroadcast` RCON command). For a `broadcast` (MSG-4), resolve the text at
   `params.messages[rotation_index]` (falling back to the single `params.message`),
   then after a successful dispatch advance `rotation_index` (only when the list
   has more than one entry) and echo the text into `chat_messages` when the task
   has a creator. Depot-window overlap skips without advancing any cursor; a
   dispatch throw records a `failed` run and likewise leaves cursors unchanged.
6. On SIGTERM/SIGINT, stop the interval, publish shutdown diagnostics, close
   the bridge, and close Postgres/Redis connections.
