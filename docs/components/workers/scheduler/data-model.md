# worker-scheduler - Data model

## Scheduled tasks

Reads enabled `scheduled_tasks` of the `restart` type on servers that are not soft-deleted, appends one `scheduled_task_runs` row per attempt (`executed` / `skipped_depot_update` / `failed`; `detail.task_type` is `restart`), audit actor `task-scheduler`. `worker-event-partition` deletes run rows older than 90 days and all but the newest 1000 per task, hourly. `last_executed_at` is the dedup cursor: a one-off row never fires again once it is set.

The `scheduled_tasks_task_type_check` constraint still admits `broadcast`, and `params` (`message`, `messages`, `templateIds`) and `rotation_index` stay in the table, so the release before #253 can still read it on rollback. The scheduler never loads or writes those rows or columns; release 2 (#254) deletes the rows, drops `rotation_index` and narrows the check.

## Stale ban-list fetch alerts

Reads `servers`, `remote_list_tokens` (active `bans` tokens bound to a server, `last_fetched_at`) and `matches.started_at` through `loadBanListFetchStaleness` (`@squad/db`). Writes `alert_events` only: one row per enabled `alert_rules` row of `type = 'custom'` whose `config.eventKind` is `remotelist.stale_fetch`, severity from `config.severity` (default `warning`), payload `{ server_id, server_name, last_fetched_at, age_seconds, latest_match_started_at, list_only_bans }`. Also reads in-force `ban` rows of `moderation_actions` (`context.enforced_via = 'remote_list'`): a server without such a ban is never alerted. A row with the same rule, `server_id` and `last_fetched_at` blocks a repeat, which is the dedup of one stale episode; no table or column was added.
