# worker-scheduler — Flows

1. Connect to Postgres, Redis, and the host bridge, then publish the scheduler
   heartbeat.
2. On each tick, run the seed schedule, one-off rotation schedule, and weekly
   profile ticks concurrently.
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
   stops the entries after it. A `restart` task has no such id: a failed cursor
   write after a restart restarts the server again on the next tick.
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
