# worker-presence-daily - Data model

Every function runs its writes in one transaction (`sql.begin`), so a failure leaves that function's previous rows intact.

## Tables written

| Table | Writer | Notes |
|---|---|---|
| `player_daily_presence` | `recomputeDailyPresence`, `accrueDailyBonuses` | PK `(player_id, day, server_id)`. Window reconciled in one `INSERT ... ON CONFLICT DO UPDATE ... WHERE IS DISTINCT FROM` plus a `DELETE` of rows sessions no longer produce; `seed_seconds` later updated by accrual. |
| `players` | both | `total_time_played_seconds` from `player_sessions.duration_seconds`; `bonus_balance` from accrual deltas. |
| `server_daily_stats` | `recomputeServerDailyStats` | Window deleted and re-inserted: one row per non-deleted server per day, including idle days. Columns: `packages/db/src/schema/server-daily-stats.ts` and the function header. Averages are time-weighted over the elapsed part of the day; peaks are exact maxima. |
| `player_coplay` | `recomputeCoplayWindow`, `recomputeCoplayForAllSessions` | One row per unordered pair (`player_a_id < player_b_id`), server and UTC day; unchanged buckets are not rewritten. |
| `bonus_transactions` | `accrueDailyBonuses` | Types `earn_online`, `earn_boost`, `earn_seed`, `reference_type = 'daily_presence'`, `reference_id = <day>`; `adjust` rows when a shrinking accrual exceeds the balance. Not audited. |

## Tables read

`player_sessions` (sessions older than 2 days are skipped unless still open), `economy_settings`, `events` (`server.seeding_started` / `server.seeding_ended`), `matches`, `chat_messages`, `combat_events`, `moderation_actions`, `players`, `servers`, `role_squad_permissions`, `player_daily_presence`.

## `player_daily_presence` row

Per player, server and UTC day: `online_seconds`, `boost_seconds`, `queue_seconds`, `seed_seconds`, `session_count`, from `player_sessions.mode`. Open sessions end at `now`; sessions spanning midnight are split by UTC day; empty rows are not written. `seed_seconds` is written as 0 by the recompute and replaced by accrual.

## Seed seconds attribution

`accrueDailyBonuses` rewrites `seed_seconds` regardless of `economy_enabled`. For a server that has ever emitted a seeding event, seed time is the intersection of the player's non-queue sessions with the reconstructed seeding windows; otherwise it falls back to a concurrency sweep against `economy_settings.seed_threshold`. A change in attribution applies retroactively to every day still in the window.

## Bonus ledger rewrite (economy enabled)

Per player with presence on the day, `amount = round(k * seconds / 3600)` per type, zero amounts skipped. The day's existing `earn_*` rows are deleted and replaced and `bonus_balance` moves by the net delta. If a shrinking delta would take the balance below zero, the uncovered part is written as an `adjust` row and the balance stops at zero. With `economy_enabled` false nothing is written to `bonus_transactions` or `bonus_balance`. A transaction-scoped advisory lock `economy-accrual:<day>` serialises concurrent runs for the same day.

Redis: heartbeat `worker:heartbeat:presence-daily` (TTL 30 s) and appends to `diag:queue`.
