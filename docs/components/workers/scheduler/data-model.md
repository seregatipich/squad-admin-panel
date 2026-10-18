# worker-scheduler - Data model

## Scheduled tasks

Reads enabled `scheduled_tasks` of the `restart` and `broadcast` types (rows of the removed `set_next_layer` / `change_layer` types are skipped), appends one `scheduled_task_runs` row per attempt (`executed` / `skipped_depot_update` / `failed`), audit actor `task-scheduler`. `worker-event-partition` deletes run rows older than 90 days and all but the newest 1000 per task, hourly. `last_executed_at` is the dedup cursor: a one-off row never fires again once it is set.

`scheduled_tasks.rotation_index integer NOT NULL DEFAULT 0`: a `broadcast` task with `params.messages` fires `messages[rotation_index % messages.length]`, then advances the cursor after each successful dispatch; a single `params.message` never advances it. On success, when `created_by` is non-null, the text is echoed into `chat_messages` (scope `broadcast`, source `panel`, `player_id = created_by`). A null creator skips the echo (`echo: 'skipped_no_author'` in the run detail, since `chat_messages.player_id` is `NOT NULL`); an echo failure (`echo: 'failed'`) never downgrades the executed run.
