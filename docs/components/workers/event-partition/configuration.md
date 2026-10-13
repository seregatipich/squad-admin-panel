# worker-event-partition - Configuration

## Environment variables

| Name | Required | Default | Description | Sensitive |
|---|---:|---|---|---|
| `DATABASE_URL` | yes | - | PostgreSQL connection string | yes |
| `REDIS_URL` | no | - | ioredis connection string. If unset the heartbeat is not published. | yes |
| `LOG_LEVEL` | no | `info` | Pino log level | no |

## Constants (not env-configurable; change in code)

| Constant | Value | Location |
|---|---|---|
| Maintenance interval | 3 600 000 ms (1 h) | `src/index.ts` |
| Postgres pool size | 1 | `src/index.ts` |
| Heartbeat | 5 s interval, 30 s TTL | `@squad/shared-config` |
| `diagnostic_events` retention / create buffer | 24 h / `[-1, 0, +1, +2]` days | `ensureDiagPartitions` |
| `events` retention (`EVENTS_RETENTION_MONTHS`) | 24 months | `ensureMonthlyPartitions` |
| Months ahead (`MONTHS_AHEAD`) | 3 (shared by `events`, `player_sessions`, DEFAULT-backed tables) | `src/index.ts` |
| Partition DDL lock wait (`PARTITION_LOCK_TIMEOUT`) | 5 s | `ensureDefaultBackedMonthlyPartitions` |
| `scheduled_task_runs` | 90 days (`SCHEDULED_TASK_RUNS_RETENTION_DAYS`) and at most the newest 1 000 rows per task (`SCHEDULED_TASK_RUNS_MAX_PER_TASK`) | `pruneScheduledTaskRuns` |

### Journal-table retention windows

`JOURNAL_RETENTION` in [`src/retention.ts`](../../../../apps/workers/event-partition/src/retention.ts): Postgres interval literals applied by `pruneJournalTables` once per hourly tick in batches of 5 000 rows (`RETENTION_BATCH_SIZE`; a statement affecting fewer rows ends the loop).

| Key | Value | Table and rule |
|---|---|---|
| `alertEventsDelivered` | `90 days` | `alert_events` with `delivered = true`, from `triggered_at` |
| `alertEventsAny` | `365 days` | `alert_events` regardless of delivery, from `triggered_at` |
| `adminsCfgSyncOutboxRelayed` | `30 days` | `admins_cfg_sync_outbox`, from `relayed_at` (never-relayed rows are never removed) |
| `scheduledTaskRuns` | `90 days` | `scheduled_task_runs`, from `executed_at` |
| `chatCommandInvocations` | `90 days` | `chat_command_invocations`, from `created_at` |
| `automationRuns` | `90 days` | `automation_runs`, from `fired_at` |
| `mediaUploadTokens` | `7 days` | `media_upload_tokens` whose `expires_at` or `used_at` is older than the window |
| `banAppealIpAfterDecision` | `30 days` | `ban_appeals.submitter_ip` set to `NULL` once `decided_at` is older |
| `banAppealIpAfterSubmission` | `90 days` | `ban_appeals.submitter_ip` set to `NULL` once `created_at` is older, decided or not |

Rows still referenced are kept: an `alert_events` row an `expiry_notifications` row points at, and a `media_upload_tokens` row a `media_files` row points at (NO ACTION foreign keys). Every statement is idempotent, so an interrupted run resumes on the next tick.
