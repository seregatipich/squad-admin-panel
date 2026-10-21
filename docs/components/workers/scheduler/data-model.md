# worker-scheduler - Data model

## Scheduled tasks

Reads enabled `scheduled_tasks` of the `restart` and `broadcast` types (rows of the removed `set_next_layer` / `change_layer` types are skipped), appends one `scheduled_task_runs` row per attempt (`executed` / `skipped_depot_update` / `failed`), audit actor `task-scheduler`. `worker-event-partition` deletes run rows older than 90 days and all but the newest 1000 per task, hourly. `last_executed_at` is the dedup cursor: a one-off row never fires again once it is set.

`scheduled_tasks.rotation_index integer NOT NULL DEFAULT 0`: a `broadcast` task with `params.messages` fires `messages[rotation_index % messages.length]`, then advances the cursor after each successful dispatch; a single `params.message` never advances it. On success, when `created_by` is non-null, the text is echoed into `chat_messages` (scope `broadcast`, source `panel`, `player_id = created_by`). A null creator skips the echo (`echo: 'skipped_no_author'` in the run detail, since `chat_messages.player_id` is `NOT NULL`); an echo failure (`echo: 'failed'`) never downgrades the executed run.

## Stale ban-list fetch alerts

Reads `servers`, `remote_list_tokens` (active `bans` tokens bound to a server, `last_fetched_at`) and `matches.started_at` through `loadBanListFetchStaleness` (`@squad/db`). Writes `alert_events` only: one row per enabled `alert_rules` row of `type = 'custom'` whose `config.eventKind` is `remotelist.stale_fetch`, severity from `config.severity` (default `warning`), payload `{ server_id, server_name, last_fetched_at, age_seconds, latest_match_started_at, list_only_bans }`. Also reads in-force `ban` rows of `moderation_actions` (`context.enforced_via = 'remote_list'`): a server without such a ban is never alerted. A row with the same rule, `server_id` and `last_fetched_at` blocks a repeat, which is the dedup of one stale episode; no table or column was added.
