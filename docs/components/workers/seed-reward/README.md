# worker-seed-reward

Runs once at startup, then daily. Sums each player's `player_daily_presence.seed_seconds` over the inclusive rolling 30-day UTC window and reconciles `players.role_id` with the reward in `economy_settings`. Only players without a role receive it; a manually assigned role is never replaced. Nothing runs while the threshold is 0.

Every grant or revocation is audited as system actor `seed-reward`, revokes the player's panel sessions and causes one Admins.cfg sync batch. Publishes `worker:heartbeat:seed-reward` and `seed_reward.*` diag events.
