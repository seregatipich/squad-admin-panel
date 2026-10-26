# worker-presence-daily - Data model

Every function runs its writes in one transaction (`sql.begin`), so a failure leaves that function's previous rows intact.

## Tables written

| Table | Writer | Notes |
|---|---|---|
| `player_daily_presence` | `recomputeDailyPresence` | PK `(player_id, day, server_id)`. Window reconciled in one `INSERT ... ON CONFLICT DO UPDATE ... WHERE IS DISTINCT FROM` plus a `DELETE` of rows sessions no longer produce. |
| `players` | `recomputeDailyPresence` | `total_time_played_seconds` from `player_sessions.duration_seconds`. |
| `server_daily_stats` | `recomputeServerDailyStats` | Window deleted and re-inserted: one row per non-deleted server per day, including idle days. Columns: `packages/db/src/schema/server-daily-stats.ts` and the function header. Averages are time-weighted over the elapsed part of the day; peaks are exact maxima. |
| `player_coplay` | `recomputeCoplayWindow`, `recomputeCoplayForAllSessions` | One row per unordered pair (`player_a_id < player_b_id`), server and UTC day; unchanged buckets are not rewritten. |

## Tables read

`server_queue_daily` (written by worker-rcon, #273) feeds `server_daily_stats.avg_queue`; `queue_seconds` of `player_daily_presence` stays 0 because no session has mode `queue`.

`player_sessions` (sessions older than 2 days are skipped unless still open), `matches`, `chat_messages`, `combat_events`, `moderation_actions`, `players`, `servers`, `role_squad_permissions`, `player_daily_presence`.

## `player_daily_presence` row

Per player, server and UTC day: `online_seconds`, `boost_seconds`, `queue_seconds`, `seed_seconds`, `session_count`, from `player_sessions.mode`. Open sessions end at `now`; sessions spanning midnight are split by UTC day; empty rows are not written.

## Seed-time counter

`seed_seconds` is the time of the player's sessions in `seed` mode. worker-rcon opens sessions in that mode while the server's seeding state machine (`apps/workers/src/rcon/seeding.ts`, thresholds `server_settings.seed_live_at` / `seed_hysteresis`) reports `seeding`, and splits every open session at each `server.seeding_started` / `server.seeding_ended` transition (`splitOpenSessionsAtSeedingTransition`), so the column covers exactly the seeding windows. It is read by the player card (`GET /api/v1/players/:playerId/seed-contribution`) and the seeding leaderboard.

Redis: heartbeat `worker:heartbeat:presence-daily` (TTL 30 s) and appends to `diag:queue`.
