# worker-event-partition - Configuration

## Environment variables

| Name | Required | Default | Description | Sensitive |
|---|---:|---|---|---|
| `DATABASE_URL` | yes | - | PostgreSQL connection string | yes |
| `REDIS_URL` | no | - | ioredis connection string. If unset the heartbeat is not published. | yes |
| `LOG_LEVEL` | no | `info` | Pino log level | no |

## Retention windows

Read once at startup by `loadRetentionConfig` (`src/retention-config.ts`); an unset or blank variable keeps the default, anything that is not a whole number inside the bounds stops the worker. What each window removes and the operator guidance: [data-retention.md](../../../operations/data-retention.md); the variable descriptions are in [environment-variables.md](../../../operations/environment-variables.md).

| Name | Default | Bounds | Table and rule |
|---|---|---|---|
| `EVENTS_RETENTION_MONTHS` | `24` | 1-1200 | `events` monthly partitions older than the window are dropped |
| `DIAGNOSTIC_EVENTS_RETENTION_DAYS` | `1` | 1-36500 | `diagnostic_events` daily partitions older than the window are dropped |
| `SCHEDULED_TASK_RUNS_RETENTION_DAYS` | `90` | 1-36500 | `scheduled_task_runs`, from `executed_at` (and at most `SCHEDULED_TASK_RUNS_MAX_PER_TASK` = 1 000 newest rows per task) |
| `ALERT_EVENTS_DELIVERED_RETENTION_DAYS` | `90` | 1-36500 | `alert_events` with `delivered = true`, from `triggered_at` |
| `ALERT_EVENTS_RETENTION_DAYS` | `365` | 1-36500 | `alert_events` regardless of delivery, from `triggered_at` |
| `ADMINS_CFG_SYNC_OUTBOX_RETENTION_DAYS` | `30` | 1-36500 | `admins_cfg_sync_outbox`, from `relayed_at` (never-relayed rows are never removed) |
| `CHAT_COMMAND_INVOCATIONS_RETENTION_DAYS` | `90` | 1-36500 | `chat_command_invocations`, from `created_at` |
| `AUTOMATION_RUNS_RETENTION_DAYS` | `90` | 1-36500 | `automation_runs`, from `fired_at` |
| `MEDIA_UPLOAD_TOKENS_RETENTION_DAYS` | `7` | 1-36500 | `media_upload_tokens` whose `expires_at` or `used_at` is older than the window |
| `BAN_APPEAL_IP_AFTER_DECISION_DAYS` | `30` | 1-36500 | `ban_appeals.submitter_ip` set to `NULL` once `decided_at` is older |
| `BAN_APPEAL_IP_AFTER_SUBMISSION_DAYS` | `90` | 1-36500 | `ban_appeals.submitter_ip` set to `NULL` once `created_at` is older, decided or not |
| `CHAT_MESSAGES_RETENTION_MONTHS` | `0` (keep) | 0-1200 | `chat_messages` monthly partitions older than the window are dropped; expired DEFAULT-partition rows are deleted in batches |
| `COMBAT_EVENTS_RETENTION_MONTHS` | `0` (keep) | 0-1200 | same for `combat_events` |
| `PLAYER_SESSIONS_RETENTION_MONTHS` | `0` (keep) | 0-1200 | same for `player_sessions` |

Rows still referenced are kept: an `alert_events` row an `expiry_notifications` row points at, and a `media_upload_tokens` row a `media_files` row points at (NO ACTION foreign keys). Journal-table statements delete (or clear) in batches of 5 000 rows (`RETENTION_BATCH_SIZE`; a statement affecting fewer rows ends the loop) once per hourly tick, and are idempotent, so an interrupted run resumes on the next tick.

## Constants (not env-configurable; change in code)

| Constant | Value | Location |
|---|---|---|
| Maintenance interval | 3 600 000 ms (1 h) | `src/index.ts` |
| Postgres pool size | 1 | `src/index.ts` |
| Heartbeat | 5 s interval, 30 s TTL | `@squad/shared-config` |
| `diagnostic_events` create buffer | `[-1, 0, +1, +2]` days | `ensureDiagPartitions` |
| Months ahead (`MONTHS_AHEAD`) | 3 (shared by `events`, `player_sessions`, DEFAULT-backed tables) | `src/index.ts` |
| Partition DDL lock wait (`PARTITION_LOCK_TIMEOUT`) | 5 s | `ensureDefaultBackedMonthlyPartitions` |
| `scheduled_task_runs` per-task cap | the newest 1 000 rows per task (`SCHEDULED_TASK_RUNS_MAX_PER_TASK`) | `pruneScheduledTaskRuns` |
