# Data Model

Reads `economy_settings.seed_reward_threshold_hours_per_month`, `economy_settings.seed_reward_role_id` and the last 30 UTC dates of `player_daily_presence.seed_seconds`.

Writes `players.role_id`, clears `players.role_expires_at`, sets `players.role_comment` to the marker `seed-reward` on a grant (cleared on revocation), and writes `audit_log` actions `seed.reward_granted` / `seed.reward_revoked`. Deleting the configured role nulls `seed_reward_role_id` through its foreign key.
