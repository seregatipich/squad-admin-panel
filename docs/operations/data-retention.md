# Data retention

What grows, who bounds it, and which window an operator can change. "Env" means a variable of [environment-variables.md](environment-variables.md); "constant" means the window is fixed in code and changing it takes a code change (and a release of the component that owns it).

## Bounded data

| Data | Window | Owner | Configurable |
|---|---|---|---|
| `events` (partitioned monthly) | 24 months | `worker-event-partition` (`EVENTS_RETENTION_MONTHS`) | constant |
| `diagnostic_events` (partitioned daily) | 24 h | `worker-event-partition` | constant |
| `scheduled_task_runs` | 90 days and the newest 1 000 rows per task | `worker-event-partition` | constant |
| `alert_events` | delivered 90 days, any 365 days | `worker-event-partition` (`JOURNAL_RETENTION`) | constant |
| `admins_cfg_sync_outbox` | 30 days after relay | `worker-event-partition` | constant |
| `chat_command_invocations`, `automation_runs` | 90 days | `worker-event-partition` | constant |
| `media_upload_tokens` | 7 days after expiry or use | `worker-event-partition` | constant |
| `ban_appeals.submitter_ip` | cleared 30 days after the decision, 90 days after submission | `worker-event-partition` | constant |
| `balancer_proposals` (`superseded`, `dismissed`) | 30 days after receipt, pruned on the next snapshot for that server | api | env `BALANCER_PROPOSAL_RETENTION_DAYS` (default 30) |
| `sessions` | deleted once `expires_at` has passed, swept hourly | api (`session-prune`) | the session lifetime: env `SESSION_TTL_SECONDS`, `SESSION_ABSOLUTE_TTL_SECONDS` |
| Redis event streams (`events:server:*`, `events:global`) | about 10 000 entries each (`MAXLEN ~`) | `@squad/worker-kit` | constant |
| Redis panel log and diagnostic streams | about 100 000 entries each | `@squad/shared-config` | constant |
| Redis host and container metrics streams | 5 760 and 2 880 entries | `@squad/shared-config` | constant |
| Squad `SquadGame*.log` files on the host | 10 days, archived into the restic staging first | bridge (`squad_log_retention_sweep`) | constant |
| restic snapshots | 7 daily, 4 weekly, 6 monthly | `backup` service | see [deployment.md](deployment.md) |

## Data with no window

These tables grow for the life of the installation. Each is either a record the panel promises to keep or has no pruner yet.

| Data | Why unbounded | Rough growth driver |
|---|---|---|
| `audit_log` | Append-only SHA-256 hash chain; `worker-audit-archiver` is a stub, so nothing archives or trims it | every audited request |
| `config_versions` | Append-only history of every written config file | every config write |
| `bonus_transactions` | Economy ledger | every accrual and spend |
| `chat_messages` | No pruner; monthly partitions are created ahead but never dropped | in-game chat volume |
| `combat_events` | No pruner; monthly partitions are never dropped | kills, damage and vehicle events |
| `player_sessions` | No pruner; monthly partitions are never dropped | player joins |
| `moderation_actions`, `player_notes`, `player_reports`, `ban_appeals` | Moderation record | moderator activity |
| `player_name_history`, `player_ip_history`, `player_daily_presence`, `server_daily_stats`, per-player weapon, vehicle and kit statistics | Deduplicated or aggregated per player, bounded by the number of players | distinct players |
| `player_api_tokens` | Revoked tokens are kept for the audit foreign key; the list endpoint returns the 50 newest revoked | token churn |

The partitioned tables (`chat_messages`, `combat_events`, `player_sessions`) are the real growth risk: a pruner belongs in `worker-event-partition` next to the `events` rotation, with a window variable that defaults to "keep everything" so existing installations behave as before. `audit_log` needs the archiver before it can be trimmed, because deleting rows breaks the hash chain that `scripts/verify-audit-chain.ts` verifies.
