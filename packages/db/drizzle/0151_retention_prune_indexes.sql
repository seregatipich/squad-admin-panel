-- Indexes for deletes that scanned their whole table.
--
--  * player_coplay (window_start): the presence-daily worker deletes and
--    rebuilds yesterday+today every hour (`WHERE window_start BETWEEN ...`), and
--    the new retention prune deletes everything older than the 90-day read
--    window. The primary key leads with the player pair, so both were
--    sequential scans (147 ms for the hourly delete on 450k rows, 23 ms with the
--    index; the gap grows with the table).
--  * chat_command_invocations (created_at), scheduled_task_runs (executed_at),
--    admins_cfg_sync_outbox (relayed_at) WHERE relayed_at IS NOT NULL: the
--    hourly journal retention in worker-event-partition deletes by age; the
--    existing indexes lead with another column, so each pass scanned the table
--    even when nothing was due. media_upload_tokens stays as 0136 left it (small
--    table, expiry indexes removed there as unused).
--
-- Rollback-safe: indexes only. None of the tables is on the large-table list.
CREATE INDEX IF NOT EXISTS player_coplay_window_start_idx
  ON player_coplay (window_start);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS chat_command_invocations_created_at_idx
  ON chat_command_invocations (created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS scheduled_task_runs_executed_at_idx
  ON scheduled_task_runs (executed_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS admins_cfg_sync_outbox_relayed_idx
  ON admins_cfg_sync_outbox (relayed_at) WHERE relayed_at IS NOT NULL;
