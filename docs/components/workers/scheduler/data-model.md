# worker-scheduler - Data model

## Rotation calendar

Reads enabled `rotation_schedule` rows; `last_executed_at` stops a one-off row from being queued twice. `rotation_profiles` holds one default profile (`weekday IS NULL`) and optional server-local weekday overrides; the selected row's `last_applied_at` prevents re-application on the same local day. Execution and application are audited with system actor label `rotation-scheduler`.

## Map auto-selection

- `server_settings` rows with `map_vote_enabled` (plus selection rule, layer/map cooldowns, optional broadcast template columns, all `map_vote_*`).
- `map_vote_candidates`: per-server pool of layer name (validated against the `layers` catalog by the API), weight 1..100, per-row enable.
- `map_vote_picks`: one decision per match. The unique `match_id` index is the idempotency guard (`INSERT ... ON CONFLICT DO NOTHING RETURNING`; no returned id means another tick owns the match). `candidate_snapshot` and `rng_seed` make a pick reproducible; `applied` / `failure_reason` (`depot_update`, `rcon_enqueue_failed`) record the outcome.
- A `rcon_enqueue_failed` pick is retried on later ticks under the same `map-vote:<matchId>` request id until the match has had 3 enqueue attempts (counted in memory, so a restarted worker gets a fresh budget); a successful retry sets `applied` and clears `failure_reason`.
- Audit actor `map-vote-scheduler`: `server.map_vote.applied`, `.skip_depot_update`, `.no_candidates` (the last once per match). One server's failure is `map_vote.server_failed` and does not stop the others.

## Scheduled tasks

Reads enabled `scheduled_tasks`, appends one `scheduled_task_runs` row per attempt (`executed` / `skipped_depot_update` / `failed`), audit actor `task-scheduler`. `worker-event-partition` deletes run rows older than 90 days and all but the newest 1000 per task, hourly. `last_executed_at` is the dedup cursor, as in `rotation_schedule`.

`scheduled_tasks.rotation_index integer NOT NULL DEFAULT 0`: a `broadcast` task with `params.messages` fires `messages[rotation_index % messages.length]`, then advances the cursor after each successful dispatch; a single `params.message` never advances it. On success, when `created_by` is non-null, the text is echoed into `chat_messages` (scope `broadcast`, source `panel`, `player_id = created_by`). A null creator skips the echo (`echo: 'skipped_no_author'` in the run detail, since `chat_messages.player_id` is `NOT NULL`); an echo failure (`echo: 'failed'`) never downgrades the executed run.
