# worker-scheduler - Data model

## Scheduled tasks

Reads enabled `scheduled_tasks` of the `restart` type on servers that are not soft-deleted, appends one `scheduled_task_runs` row per attempt (`executed` / `skipped_depot_update` / `failed`; `detail.task_type` is `restart`), audit actor `task-scheduler`. `worker-event-partition` deletes run rows older than 90 days and all but the newest 1000 per task, hourly. `last_executed_at` is the dedup cursor: a one-off row never fires again once it is set.

`scheduled_tasks_task_type_check` admits only `restart` and `params` is always `{}`: migration `0164_drop_economy` (#254) deleted the `broadcast` rows of the removed broadcast tasks (#253) with their runs; their `rotation_index` column is no longer in the schema and is dropped by the next migration.

## Stale ban-list fetch alerts

Reads `servers`, `remote_list_tokens` (active `bans` tokens bound to a server, `last_fetched_at`) and `matches.started_at` through `loadBanListFetchStaleness` (`@squad/db`). Writes `alert_events` only: one row per enabled `alert_rules` row of `type = 'custom'` whose `config.eventKind` is `remotelist.stale_fetch`, severity from `config.severity` (default `warning`), payload `{ server_id, server_name, last_fetched_at, age_seconds, latest_match_started_at, list_only_bans }`. Also reads in-force `ban` rows of `moderation_actions` (`context.enforced_via = 'remote_list'`): a server without such a ban is never alerted. A row with the same rule, `server_id` and `last_fetched_at` blocks a repeat, which is the dedup of one stale episode; no table or column was added.
