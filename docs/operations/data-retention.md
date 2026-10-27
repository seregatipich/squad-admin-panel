# Data retention

What grows, who bounds it, and which window an operator can change. "Env" means a variable of [environment-variables.md](environment-variables.md); "constant" means the window is fixed in code and changing it takes a code change (and a release of the component that owns it).

Every window of `worker-event-partition` is an environment variable of that worker with the default the code had before the windows became configurable, so an installation that sets nothing prunes exactly as before. A value that is not a whole number inside its bounds (1-36500 days, 1-1200 months; 0-1200 for the opt-in windows) stops the worker at startup. Compose forwards each variable to the service that runs the pruner (`infrastructure/docker/compose.base.yml`).

## Bounded data

| Data | Default window | Owner | Env |
|---|---|---|---|
| `events` (partitioned monthly) | 24 months | `worker-event-partition` | `EVENTS_RETENTION_MONTHS` |
| `diagnostic_events` (partitioned daily) | 1 day (24 h) | `worker-event-partition` | `DIAGNOSTIC_EVENTS_RETENTION_DAYS` |
| `rcon_command_journal` (partitioned daily, append-only) | 90 days | `worker-event-partition` | `RCON_COMMAND_JOURNAL_RETENTION_DAYS` |
| `scheduled_task_runs` | 90 days and the newest 1 000 rows per task; `worker-scheduler` additionally sweeps it hourly at 30 days, so the effective window is the shorter of the two | `worker-event-partition`, `worker-scheduler` | `SCHEDULED_TASK_RUNS_RETENTION_DAYS`, `SCHEDULER_RUN_RETENTION_DAYS` |
| `alert_events` | delivered 90 days, any 365 days | `worker-event-partition` | `ALERT_EVENTS_DELIVERED_RETENTION_DAYS`, `ALERT_EVENTS_RETENTION_DAYS` |
| `admins_cfg_sync_outbox` | 30 days after relay | `worker-event-partition` | `ADMINS_CFG_SYNC_OUTBOX_RETENTION_DAYS` |
| `chat_command_invocations` | 90 days | `worker-event-partition` | `CHAT_COMMAND_INVOCATIONS_RETENTION_DAYS` |
| `automation_runs` | 90 days | `worker-event-partition` | `AUTOMATION_RUNS_RETENTION_DAYS` |
| `media_upload_tokens` | 7 days after expiry or use | `worker-event-partition` | `MEDIA_UPLOAD_TOKENS_RETENTION_DAYS` |
| `chat_messages` (partitioned monthly) | keep everything | `worker-event-partition` | `CHAT_MESSAGES_RETENTION_MONTHS` (0 or blank keeps everything) |
| `combat_events` (partitioned monthly) | keep everything | `worker-event-partition` | `COMBAT_EVENTS_RETENTION_MONTHS` (0 or blank keeps everything) |
| `player_sessions` (partitioned monthly) | keep everything | `worker-event-partition` | `PLAYER_SESSIONS_RETENTION_MONTHS` (0 or blank keeps everything) |
| `sessions` | deleted once `expires_at` has passed, swept hourly | api (`session-prune`) | the session lifetime: `SESSION_TTL_SECONDS`, `SESSION_ABSOLUTE_TTL_SECONDS` |
| Redis event streams (`events:server:*`, `events:global`) | about 10 000 entries each (`MAXLEN ~`) | `@squad/worker-kit` | constant |
| Redis panel log and diagnostic streams | about 100 000 entries each | `@squad/shared-config` | constant |
| Redis `rcon:journal` (journal rows on their way to the database) | about 100 000 entries; delivered entries are deleted at once, so the cap only matters during a database outage | `worker-rcon` | constant |
| Redis `rcon:commands:{serverId}` (queued RCON requests, kept after the `XACK`) | about 500 entries per server (`MAXLEN ~`, roughly two weeks at today's volume); each holds the request id, command, arguments (player ids, reason and message text), actor and enqueue time | the producers (`enqueueRconCommand`, `sendRconCommandViaWorker`) | constant |
| Redis host and container metrics streams | 5 760 and 2 880 entries | `@squad/shared-config` | constant |
| Squad `SquadGame*.log` files on the host | 10 days, archived into the restic staging first | bridge (`squad_log_retention_sweep`) | constant (`squadLogRetentionDays` in `apps/bridge/internal/handlers/retention.go`; the bridge is a host systemd service that reads no compose environment, so it needs a bridge release to change) |
| restic snapshots | 7 daily, 4 weekly, 6 monthly | `backup` service | see [deployment.md](deployment.md) |

### How the windows are applied

- Partitioned tables are pruned by dropping whole monthly partitions older than the window: the current month plus the configured number of months before it are kept, and a partition is removed only when its whole month is older. No row-by-row `DELETE` runs against the partitions. Rows parked in the table's `<name>_default` partition (written while the rotation was down longer than the partitions ahead) that are older than the same boundary are deleted in batches of 5 000 rows per statement. The pruner is `pruneMonthlyTable` in `apps/workers/src/event-partition/monthly-retention.ts`, run from the hourly tick.
- Unpartitioned journal tables are pruned in batches of 5 000 rows per statement, once per hourly tick.
- Dropping a partition is irreversible and the data is not archived. Before enabling `CHAT_MESSAGES_RETENTION_MONTHS`, `COMBAT_EVENTS_RETENTION_MONTHS` or `PLAYER_SESSIONS_RETENTION_MONTHS`, make sure a database backup covers the history you want to keep (see [deployment.md](deployment.md)). `player_sessions` is the source of lifetime playtime, match rosters and the player dossier: a window there shortens all of them.
- No index is added for these pruners: a partition drop needs none, and the DEFAULT partitions hold few rows.

## Data with no window

These tables grow for the life of the installation. Each is either a record the panel promises to keep or has no pruner yet.

| Data | Why unbounded | Rough growth driver |
|---|---|---|
| `audit_log` | Append-only SHA-256 hash chain; `worker-audit-archiver` is a stub, so nothing archives or trims it | every audited request |
| `config_versions` | Append-only history of every written config file | every config write, and every changed file in an external server's config snapshot push (an unchanged push stores nothing) |
| `moderation_actions`, `player_notes`, `player_reports` | Moderation record | moderator activity |
| `player_name_history`, `player_ip_history`, `player_daily_presence`, `server_daily_stats`, per-player weapon, vehicle and kit statistics | Deduplicated or aggregated per player, bounded by the number of players | distinct players |
| `server_queue_daily` | One row per server per UTC day (primary key `server_id, day`: a counter updated in place by every RCON poll, never appended); no pruner, removed with the server row. About 365 rows per server per year | calendar days a server is polled |
| `player_api_tokens` | Revoked tokens are kept for the audit foreign key; the list endpoint returns the 50 newest revoked | token churn |
| `remote_list_tokens` | Revoked tokens are kept for the audit trail | tokens an operator creates |
| `config_snapshot_tokens` | Revoked tokens are kept for the audit trail; removed with the server row | tokens an operator creates for an external server |
| `config_snapshot_state` | One row per external server, replaced by every push; removed with the server row | every config snapshot push (every 2 minutes per host) |
| `chat_messages`, `combat_events`, `player_sessions` | Kept unless the opt-in window above is set | in-game chat volume, kills and damage, player joins |

`audit_log` needs the archiver before it can be trimmed, because deleting rows breaks the hash chain that `scripts/verify-audit-chain.ts` verifies.
