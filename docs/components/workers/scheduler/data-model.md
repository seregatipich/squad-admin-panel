# worker-scheduler - Data model

## Rotation calendar

Reads enabled `rotation_schedule` rows; `last_executed_at` stops a one-off row from being queued twice. `rotation_profiles` holds one default profile (`weekday IS NULL`) and optional server-local weekday overrides; the selected row's `last_applied_at` prevents re-application on the same local day. Execution and application are audited with system actor label `rotation-scheduler`.

## Scheduled tasks

Reads enabled `scheduled_tasks`, appends one `scheduled_task_runs` row per attempt (`executed` / `skipped_depot_update` / `failed`), audit actor `task-scheduler`. `worker-event-partition` deletes run rows older than 90 days and all but the newest 1000 per task, hourly. `last_executed_at` is the dedup cursor, as in `rotation_schedule`.

`scheduled_tasks.rotation_index integer NOT NULL DEFAULT 0`: a `broadcast` task with `params.messages` fires `messages[rotation_index % messages.length]`, then advances the cursor after each successful dispatch; a single `params.message` never advances it. On success, when `created_by` is non-null, the text is echoed into `chat_messages` (scope `broadcast`, source `panel`, `player_id = created_by`). A null creator skips the echo (`echo: 'skipped_no_author'` in the run detail, since `chat_messages.player_id` is `NOT NULL`); an echo failure (`echo: 'failed'`) never downgrades the executed run.
